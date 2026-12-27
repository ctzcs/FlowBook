package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/netproxy"
)

// AIConfig stores the user's OpenAI-compatible AI API settings (kept separate from notes data).
type AIConfig struct {
	Provider string            `json:"provider"` // "opencode-go" | "deepseek" | "openai" | "custom"
	BaseURL  string            `json:"baseUrl"`
	APIKey   string            `json:"apiKey"`
	Model    string            `json:"model"`
	Headers  map[string]string `json:"headers,omitempty"`
}

// AIProviderPreset provides quick-fill defaults for common OpenAI-compatible providers.
type AIProviderPreset struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	BaseURL      string `json:"baseUrl"`
	DefaultModel string `json:"defaultModel"`
	Hint         string `json:"hint"`
}

var aiProviderPresets = []AIProviderPreset{
	{
		ID:           "opencode-go",
		Name:         "OpenCode Go",
		BaseURL:      "https://opencode.ai/zen/go/v1",
		DefaultModel: "deepseek-v4-pro",
		Hint:         "OpenCode Zen / Go 端点，支持 deepseek-v4-pro、kimi-k3、glm-5.3、qwen3.8-max 等模型",
	},
	{
		ID:           "deepseek",
		Name:         "DeepSeek",
		BaseURL:      "https://api.deepseek.com/v1",
		DefaultModel: "deepseek-chat",
		Hint:         "DeepSeek 官方 API，常用模型 deepseek-chat / deepseek-reasoner",
	},
	{
		ID:           "openai",
		Name:         "OpenAI",
		BaseURL:      "https://api.openai.com/v1",
		DefaultModel: "gpt-4o-mini",
		Hint:         "OpenAI 官方接口",
	},
	{
		ID:           "custom",
		Name:         "自定义兼容 API",
		BaseURL:      "",
		DefaultModel: "",
		Hint:         "支持任意 OpenAI Chat Completions 兼容端点（含 OpenRouter、硅基流动、本地 Ollama 等）",
	},
}

// AIService manages AI API configuration and generates daily/weekly/monthly review summaries.
type AIService struct {
	mu     sync.Mutex
	flow   *FlowService
	client *http.Client
}

func NewAIService(flow *FlowService) *AIService {
	return &AIService{
		flow: flow,
		client: &http.Client{
			Transport: netproxy.Transport(),
			Timeout:   120 * time.Second,
		},
	}
}

func (a *AIService) configPath() (string, error) {
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "ai-config.json"), nil
}

// GetPresets returns built-in provider presets for quick setup.
func (a *AIService) GetPresets() []AIProviderPreset {
	out := make([]AIProviderPreset, len(aiProviderPresets))
	copy(out, aiProviderPresets)
	return out
}

// GetConfig loads the saved AI configuration.
func (a *AIService) GetConfig() (AIConfig, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.loadConfigLocked()
}

func (a *AIService) loadConfigLocked() (AIConfig, error) {
	path, err := a.configPath()
	if err != nil {
		return AIConfig{}, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return AIConfig{
				Provider: "opencode-go",
				BaseURL:  "https://opencode.ai/zen/go/v1",
				Model:    "deepseek-v4-pro",
			}, nil
		}
		return AIConfig{}, err
	}
	var cfg AIConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return AIConfig{}, err
	}
	return cfg, nil
}

// SaveConfig persists the user's AI API settings with 0600 permissions.
func (a *AIService) SaveConfig(cfg AIConfig) (AIConfig, error) {
	cfg.Provider = strings.TrimSpace(cfg.Provider)
	cfg.BaseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	cfg.APIKey = strings.TrimSpace(cfg.APIKey)
	cfg.Model = strings.TrimSpace(cfg.Model)
	if len(cfg.Headers) > 0 {
		cleaned := make(map[string]string, len(cfg.Headers))
		for k, v := range cfg.Headers {
			k = strings.TrimSpace(k)
			v = strings.TrimSpace(v)
			if k != "" {
				cleaned[k] = v
			}
		}
		cfg.Headers = cleaned
	} else {
		cfg.Headers = nil
	}

	a.mu.Lock()
	defer a.mu.Unlock()

	path, err := a.configPath()
	if err != nil {
		return AIConfig{}, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return AIConfig{}, err
	}
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return AIConfig{}, err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return AIConfig{}, err
	}
	if err := os.Rename(tmp, path); err != nil {
		return AIConfig{}, err
	}
	return cfg, nil
}

func buildChatEndpoint(baseURL string) (string, error) {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" {
		return "", errors.New("API Base URL 不能为空")
	}
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", errors.New("API Base URL 格式无效，需要以 http:// 或 https:// 开头")
	}
	if strings.HasSuffix(base, "/chat/completions") {
		return base, nil
	}
	return base + "/chat/completions", nil
}

func isLocalEndpoint(rawURL string) bool {
	u, err := url.Parse(rawURL)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chatRequest struct {
	Model       string        `json:"model"`
	Messages    []chatMessage `json:"messages"`
	Temperature float64       `json:"temperature,omitempty"`
}

type chatResponse struct {
	Choices []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func (a *AIService) callChat(ctx context.Context, cfg AIConfig, systemPrompt, userPrompt string) (string, error) {
	endpoint, err := buildChatEndpoint(cfg.BaseURL)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(cfg.Model) == "" {
		return "", errors.New("请先在 AI 设置中填写模型名称 (Model)")
	}
	hasCustomAuth := false
	for k, v := range cfg.Headers {
		if strings.EqualFold(strings.TrimSpace(k), "Authorization") && strings.TrimSpace(v) != "" {
			hasCustomAuth = true
			break
		}
	}
	if strings.TrimSpace(cfg.APIKey) == "" && !hasCustomAuth && !isLocalEndpoint(endpoint) {
		return "", errors.New("NO_API_KEY: 请先在「设置与关于」的 AI 设置中填写 API Key")
	}

	reqBody := chatRequest{
		Model: strings.TrimSpace(cfg.Model),
		Messages: []chatMessage{
			{Role: "system", Content: systemPrompt},
			{Role: "user", Content: userPrompt},
		},
		Temperature: 0.4,
	}
	payload, err := json.Marshal(reqBody)
	if err != nil {
		return "", err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	if key := strings.TrimSpace(cfg.APIKey); key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	for k, v := range cfg.Headers {
		k = strings.TrimSpace(k)
		if k != "" {
			req.Header.Set(k, strings.TrimSpace(v))
		}
	}

	resp, err := a.client.Do(req)
	if err != nil {
		return "", fmt.Errorf("请求 AI 接口失败：%w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return "", fmt.Errorf("读取 AI 响应失败：%w", err)
	}

	var parsed chatResponse
	_ = json.Unmarshal(body, &parsed)

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if parsed.Error != nil && strings.TrimSpace(parsed.Error.Message) != "" {
			return "", fmt.Errorf("API 返回错误 (%d)：%s", resp.StatusCode, parsed.Error.Message)
		}
		snippet := strings.TrimSpace(string(body))
		if len(snippet) > 240 {
			snippet = snippet[:240] + "…"
		}
		return "", fmt.Errorf("API 返回状态 %d：%s", resp.StatusCode, snippet)
	}

	if len(parsed.Choices) == 0 || strings.TrimSpace(parsed.Choices[0].Message.Content) == "" {
		return "", errors.New("AI 返回了空内容")
	}
	return strings.TrimSpace(parsed.Choices[0].Message.Content), nil
}

// TestConnection verifies that the supplied AI configuration can reach the model.
func (a *AIService) TestConnection(ctx context.Context, cfg AIConfig) (string, error) {
	reply, err := a.callChat(
		ctx,
		cfg,
		"你是一个连通性测试助手。",
		"请只回复：连接成功",
	)
	if err != nil {
		return "", err
	}
	return reply, nil
}

// GenerateReviewSummary gathers all tasks, projects, Feynman Markdown blocks, and mistakes
// in [startDate, endDate], asks the configured AI for a concise objective review, and saves it.
func (a *AIService) GenerateReviewSummary(ctx context.Context, scope, title, startDate, endDate, noteKey string) (NoteEntry, error) {
	a.mu.Lock()
	cfg, err := a.loadConfigLocked()
	a.mu.Unlock()
	if err != nil {
		return NoteEntry{}, err
	}

	contextDoc, hasRecords, err := a.flow.buildAIReviewContext(scope, title, startDate, endDate)
	if err != nil {
		return NoteEntry{}, err
	}
	if !hasRecords {
		return NoteEntry{}, errors.New("该周期内暂无主线任务、笔记区块或纠错记录，无法生成有效总结")
	}

	systemPrompt := `你是用户的个人工作复盘助手。
要求：
1. 禁止客套、夸奖或说教，保持平实客观，直接基于给定记录提炼结论。
2. 使用简洁的中文 Markdown 输出，包含以下三个部分：
## 一、进展与推进
（按项目归纳已完成的主线、核心进展与未完成/挂起卡点）

## 二、有价值的思考沉淀
（提炼输入中值得保留的设计洞察、方法论或关键判断；如无则简述“暂无”）

## 三、纠偏与下一步建议
（指出重复出现的问题模式，给出 1~3 条直接可落地的改进动作）

3. 总字数控制在 500 字以内，不要编造输入里不存在的事实。`

	summary, err := a.callChat(ctx, cfg, systemPrompt, contextDoc)
	if err != nil {
		return NoteEntry{}, err
	}

	return a.flow.SaveNote(noteKey, summary)
}

func (s *FlowService) buildAIReviewContext(scope, title, startDate, endDate string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return "", false, err
	}

	projNames := map[string]string{}
	for _, p := range s.data.Projects {
		projNames[p.ID] = p.Name
	}

	var tasks []Task
	for _, t := range s.data.Tasks {
		if t.Date >= startDate && t.Date <= endDate {
			tasks = append(tasks, t)
		}
	}
	sort.Slice(tasks, func(i, j int) bool {
		if tasks[i].Date != tasks[j].Date {
			return tasks[i].Date < tasks[j].Date
		}
		return tasks[i].Order < tasks[j].Order
	})

	var blocks []NoteBlock
	for _, b := range s.data.Blocks {
		if b.Date >= startDate && b.Date <= endDate && strings.TrimSpace(b.Content) != "" {
			blocks = append(blocks, b)
		}
	}
	sort.Slice(blocks, func(i, j int) bool {
		if blocks[i].Date != blocks[j].Date {
			return blocks[i].Date < blocks[j].Date
		}
		return blocks[i].Order < blocks[j].Order
	})

	var insights []Mistake
	var issues []Mistake
	for _, m := range s.data.Mistakes {
		if m.Date >= startDate && m.Date <= endDate {
			if m.Kind == "insight" {
				insights = append(insights, m)
			} else {
				issues = append(issues, m)
			}
		}
	}

	if len(tasks) == 0 && len(blocks) == 0 && len(insights) == 0 && len(issues) == 0 {
		return "", false, nil
	}

	var b strings.Builder
	fmt.Fprintf(&b, "周期类型：%s\n标题：%s\n日期范围：%s ~ %s\n\n", scope, title, startDate, endDate)

	b.WriteString("### 主线任务记录\n")
	if len(tasks) == 0 {
		b.WriteString("- 无\n")
	} else {
		childrenByParent := map[string][]Task{}
		taskExists := map[string]bool{}
		for _, t := range tasks {
			taskExists[t.ID] = true
		}
		var roots []Task
		for _, t := range tasks {
			if t.ParentID != "" && taskExists[t.ParentID] {
				childrenByParent[t.ParentID] = append(childrenByParent[t.ParentID], t)
			} else {
				roots = append(roots, t)
			}
		}
		var writeTaskTree func(list []Task, depth int)
		writeTaskTree = func(list []Task, depth int) {
			indent := strings.Repeat("  ", depth)
			for _, t := range list {
				pLabel := ""
				if depth == 0 {
					if name, ok := projNames[t.ProjectID]; ok {
						pLabel = "[" + name + "] "
					}
				}
				anchor := ""
				if t.Anchor != "" {
					anchor = "（挂起锚点：" + t.Anchor + "）"
				}
				fmt.Fprintf(&b, "%s- [%s] (%s) %s%s%s\n", indent, t.Date, t.Status, pLabel, t.Title, anchor)
				if kids := childrenByParent[t.ID]; len(kids) > 0 {
					writeTaskTree(kids, depth+1)
				}
			}
		}
		writeTaskTree(roots, 0)
	}
	b.WriteString("\n")

	if len(insights) > 0 {
		b.WriteString("### 有价值的思考沉淀\n")
		for _, m := range insights {
			pLabel := ""
			if name, ok := projNames[m.ProjectID]; ok {
				pLabel = "[" + name + "] "
			}
			fmt.Fprintf(&b, "- [%s] %s#%s %s\n", m.Date, pLabel, m.Tag, m.Summary)
		}
		b.WriteString("\n")
	}

	b.WriteString("### 踩坑与纠偏记录\n")
	if len(issues) == 0 {
		b.WriteString("- 无\n")
	} else {
		for _, m := range issues {
			pLabel := ""
			if name, ok := projNames[m.ProjectID]; ok {
				pLabel = "[" + name + "] "
			}
			fmt.Fprintf(&b, "- [%s] %s#%s %s\n", m.Date, pLabel, m.Tag, m.Summary)
		}
	}
	b.WriteString("\n")

	if len(blocks) > 0 {
		b.WriteString("### 费曼笔记区块内容\n")
		const maxChars = 4000
		written := 0
		blockChildren := map[string][]NoteBlock{}
		blockExists := map[string]bool{}
		for _, blk := range blocks {
			blockExists[blk.ID] = true
		}
		var rootBlocks []NoteBlock
		for _, blk := range blocks {
			if blk.ParentID != "" && blockExists[blk.ParentID] {
				blockChildren[blk.ParentID] = append(blockChildren[blk.ParentID], blk)
			} else {
				rootBlocks = append(rootBlocks, blk)
			}
		}
		truncated := false
		var writeBlockTree func(list []NoteBlock, depth int)
		writeBlockTree = func(list []NoteBlock, depth int) {
			indent := strings.Repeat("  ", depth)
			for _, blk := range list {
				if truncated {
					return
				}
				pLabel := ""
				if depth == 0 {
					if name, ok := projNames[blk.ProjectID]; ok {
						pLabel = "[" + name + "] "
					}
				}
				line := fmt.Sprintf("%s- [%s] %s%s\n", indent, blk.Date, pLabel, strings.TrimSpace(blk.Content))
				if written+len(line) > maxChars {
					b.WriteString("…（其余笔记已截断）\n")
					truncated = true
					return
				}
				b.WriteString(line)
				written += len(line)
				if kids := blockChildren[blk.ID]; len(kids) > 0 {
					writeBlockTree(kids, depth+1)
				}
			}
		}
		writeBlockTree(rootBlocks, 0)
		b.WriteString("\n")
	}

	return b.String(), true, nil
}
