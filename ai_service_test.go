package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestAIServiceSummaryWorkflow(t *testing.T) {
	tmpDir := t.TempDir()
	mygo.App.SetPath(mygo.PathUserData, tmpDir)

	var receivedAuth string
	var receivedCustomHeader string
	var receivedReq chatRequest

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		receivedAuth = r.Header.Get("Authorization")
		receivedCustomHeader = r.Header.Get("X-Opencode-Client")
		if err := json.NewDecoder(r.Body).Decode(&receivedReq); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{
					"message": map[string]any{
						"content": "## 一、各项目与主线推进\n- 完成战斗状态机\n\n## 二、重复犯错与失焦归因\n- #等AI跑偏 1 次\n\n## 三、下一阶段防错动作\n- 挂起前写清锚点",
					},
				},
			},
		})
	}))
	defer srv.Close()

	flow := NewFlowService()
	ai := NewAIService(flow)

	// Seed a day's data.
	proj, _ := flow.AddProject("肉鸽卡牌", "#3b82f6")
	_, _ = flow.AddTask("2026-12-27", "实现战斗状态机", true, TaskStatusDone, "", proj.ID, "")
	_, _ = flow.SaveBlock("", "2026-12-27", "# 状态机笔记\n已拆解回合结算", proj.ID, "", "")
	_, _ = flow.AddMistake("2026-12-27", "insight", "把战斗结算做成纯状态流转更稳定", "架构", "", "", proj.ID)
	_, _ = flow.AddMistake("2026-12-27", "issue", "等生成时去刷了别的页面", "等AI跑偏", "", "", proj.ID)

	// Save AI config pointing to test server, including custom headers.
	_, err := ai.SaveConfig(AIConfig{
		Provider: "opencode-go",
		BaseURL:  srv.URL + "/v1",
		APIKey:   "sk-test-123",
		Model:    "deepseek-v4-pro",
		Headers: map[string]string{
			"X-Opencode-Client": "flowbook-test",
		},
	})
	if err != nil {
		t.Fatalf("SaveConfig failed: %v", err)
	}

	entry, err := ai.GenerateReviewSummary(
		context.Background(),
		"日总结",
		"日总结 2026-12-27",
		"2026-12-27",
		"2026-12-27",
		"day-summary:2026-12-27",
	)
	if err != nil {
		t.Fatalf("GenerateReviewSummary failed: %v", err)
	}
	if receivedAuth != "Bearer sk-test-123" {
		t.Fatalf("unexpected auth header: %q", receivedAuth)
	}
	if receivedCustomHeader != "flowbook-test" {
		t.Fatalf("unexpected custom header: %q", receivedCustomHeader)
	}
	if receivedReq.Model != "deepseek-v4-pro" {
		t.Fatalf("unexpected model: %q", receivedReq.Model)
	}
	if len(receivedReq.Messages) != 2 || !strings.Contains(receivedReq.Messages[1].Content, "实现战斗状态机") {
		t.Fatalf("prompt missing task context: %+v", receivedReq.Messages)
	}
	if !strings.Contains(entry.Content, "各项目与主线推进") {
		t.Fatalf("unexpected summary content: %q", entry.Content)
	}

	// Verify it was persisted into notes.
	snap, _ := flow.GetSnapshot()
	found := false
	for _, n := range snap.Notes {
		if n.Key == "day-summary:2026-12-27" && strings.Contains(n.Content, "完成战斗状态机") {
			found = true
		}
	}
	if !found {
		t.Fatalf("summary was not persisted in notes")
	}
}
