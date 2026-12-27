package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

// TaskStatus represents the focus state of a daily task.
type TaskStatus string

const (
	TaskStatusFocus   TaskStatus = "focus"
	TaskStatusWaiting TaskStatus = "waiting"
	TaskStatusTodo    TaskStatus = "todo"
	TaskStatusDone    TaskStatus = "done"
	TaskStatusDropped TaskStatus = "dropped"
)

// Project groups tasks, parking ideas, note blocks, and mistakes (e.g. different game projects).
type Project struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Color     string `json:"color"`
	Archived  bool   `json:"archived,omitempty"`
	CreatedAt string `json:"createdAt"`
}

// Task is a main-line goal or nested sub-task anchored to a specific day.
type Task struct {
	ID        string     `json:"id"`
	ParentID  string     `json:"parentId,omitempty"`
	Date      string     `json:"date"`
	Title     string     `json:"title"`
	IsMain    bool       `json:"isMain"`
	Status    TaskStatus `json:"status"`
	Anchor    string     `json:"anchor"`
	ProjectID string     `json:"projectId,omitempty"`
	Order     int        `json:"order"`
	CreatedAt string     `json:"createdAt"`
	UpdatedAt string     `json:"updatedAt"`
}

// NoteBlock is a Notion-style draggable Markdown block belonging to a day (and optionally nested under another block).
type NoteBlock struct {
	ID        string `json:"id"`
	ParentID  string `json:"parentId,omitempty"`
	Date      string `json:"date"`
	ProjectID string `json:"projectId,omitempty"`
	Content   string `json:"content"`
	Order     int    `json:"order"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

// ParkingItem is a quick idea captured during work/AI-wait without breaking focus.
type ParkingItem struct {
	ID        string `json:"id"`
	Content   string `json:"content"`
	ProjectID string `json:"projectId,omitempty"`
	Order     int    `json:"order"`
	Archived  bool   `json:"archived"`
	CreatedAt string `json:"createdAt"`
}

// Mistake is a lightweight daily reflection entry: either a valuable thought ("insight")
// or a pitfall/focus-drift correction ("issue").
type Mistake struct {
	ID        string `json:"id"`
	Date      string `json:"date"`
	Kind      string `json:"kind,omitempty"` // "insight" | "issue" (default "issue")
	Summary   string `json:"summary"`
	Tag       string `json:"tag"`
	FixAction string `json:"fixAction"`
	TaskID    string `json:"taskId,omitempty"`
	ProjectID string `json:"projectId,omitempty"`
	CreatedAt string `json:"createdAt"`
}

// Rule is a distilled guardrail ("weight update") trained to prevent repeated errors.
type Rule struct {
	ID              string `json:"id"`
	Title           string `json:"title"`
	Tag             string `json:"tag"`
	Active          bool   `json:"active"`
	Streak          int    `json:"streak"`
	LastCheckedDate string `json:"lastCheckedDate,omitempty"`
	LastOutcome     string `json:"lastOutcome,omitempty"` // "kept" | "broken"
	Graduated       bool   `json:"graduated"`
	CreatedAt       string `json:"createdAt"`
}

// NoteEntry stores a short reflection for a week or month (and legacy day notes).
type NoteEntry struct {
	Key       string `json:"key"`
	Content   string `json:"content"`
	UpdatedAt string `json:"updatedAt"`
}

// PrincipleCard is a high-density methodology / playbook card (Sticky Note style).
type PrincipleCard struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Content   string `json:"content"`
	Color     string `json:"color"` // "yellow" | "paper" | "blue" | "green" | "rose"
	ProjectID string `json:"projectId,omitempty"`
	Order     int    `json:"order"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

// StoreSnapshot is the full persisted state returned to the frontend.
type StoreSnapshot struct {
	Projects   []Project       `json:"projects"`
	Tasks      []Task          `json:"tasks"`
	Blocks     []NoteBlock     `json:"blocks"`
	Parking    []ParkingItem   `json:"parking"`
	Mistakes   []Mistake       `json:"mistakes"`
	Rules      []Rule          `json:"rules"`
	Notes      []NoteEntry     `json:"notes"`
	Principles []PrincipleCard `json:"principles"`
	CustomTags []string        `json:"customTags"`
	DataPath   string          `json:"dataPath"`
}

type persistedData struct {
	SchemaVersion int             `json:"schemaVersion"`
	Projects      []Project       `json:"projects"`
	Tasks         []Task          `json:"tasks"`
	Blocks        []NoteBlock     `json:"blocks"`
	Parking       []ParkingItem   `json:"parking"`
	Mistakes      []Mistake       `json:"mistakes"`
	Rules         []Rule          `json:"rules"`
	Notes         []NoteEntry     `json:"notes"`
	Principles    []PrincipleCard `json:"principles"`
	CustomTags    []string        `json:"customTags"`
}

var projectPalette = []string{
	"#3b82f6", // blue
	"#10b981", // emerald
	"#f59e0b", // amber
	"#8b5cf6", // violet
	"#ec4899", // pink
	"#06b6d4", // cyan
	"#ef4444", // red
}

// FlowService exposes focus, projects, draggable Markdown blocks, parking lot, mistakes, principles, and review persistence.
type FlowService struct {
	mu                  sync.Mutex
	loaded              bool
	dataPath            string
	data                persistedData
	onPrinciplesChanged func(id string, deleted bool)
}

func NewFlowService() *FlowService {
	return &FlowService{}
}

func (s *FlowService) ensureLoadedLocked() error {
	if s.loaded {
		return nil
	}
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return err
	}
	s.dataPath = filepath.Join(dir, "flowbook-data.json")
	raw, err := os.ReadFile(s.dataPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s.data = defaultSeedData()
			s.loaded = true
			return s.saveLocked()
		}
		return err
	}
	var parsed persistedData
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return fmt.Errorf("failed to parse %s: %w", s.dataPath, err)
	}
	if parsed.Projects == nil {
		parsed.Projects = []Project{}
	}
	if parsed.Tasks == nil {
		parsed.Tasks = []Task{}
	}
	if parsed.Blocks == nil {
		parsed.Blocks = []NoteBlock{}
	}
	if parsed.Parking == nil {
		parsed.Parking = []ParkingItem{}
	}
	if parsed.Mistakes == nil {
		parsed.Mistakes = []Mistake{}
	}
	if parsed.Rules == nil {
		parsed.Rules = []Rule{}
	}
	if parsed.Notes == nil {
		parsed.Notes = []NoteEntry{}
	}
	if parsed.Principles == nil {
		parsed.Principles = []PrincipleCard{}
	}
	if parsed.CustomTags == nil {
		parsed.CustomTags = []string{}
	}

	// Migrate legacy day:YYYY-MM-DD plain-text notes into Markdown blocks if none exist for that date.
	migrated := false
	hasDayBlock := map[string]bool{}
	for _, b := range parsed.Blocks {
		hasDayBlock[b.Date] = true
	}
	now := time.Now().Format(time.RFC3339)
	for _, n := range parsed.Notes {
		if strings.HasPrefix(n.Key, "day:") && strings.TrimSpace(n.Content) != "" {
			day := strings.TrimPrefix(n.Key, "day:")
			if !hasDayBlock[day] {
				chunks := strings.Split(strings.ReplaceAll(n.Content, "\r\n", "\n"), "\n\n")
				ord := 0
				for _, c := range chunks {
					c = strings.TrimSpace(c)
					if c == "" {
						continue
					}
					parsed.Blocks = append(parsed.Blocks, NoteBlock{
						ID:        newID("blk"),
						Date:      day,
						Content:   c,
						Order:     ord,
						CreatedAt: now,
						UpdatedAt: now,
					})
					ord++
				}
				hasDayBlock[day] = true
				migrated = true
			}
		}
	}

	s.data = parsed
	s.loaded = true
	if migrated {
		return s.saveLocked()
	}
	return nil
}

func defaultSeedData() persistedData {
	return persistedData{
		SchemaVersion: 2,
		Projects:      []Project{},
		Tasks:         []Task{},
		Blocks:        []NoteBlock{},
		Parking:       []ParkingItem{},
		Mistakes:      []Mistake{},
		Rules:         []Rule{},
		Notes:         []NoteEntry{},
		Principles:    []PrincipleCard{},
		CustomTags:    []string{},
	}
}

func (s *FlowService) saveLocked() error {
	if s.dataPath == "" {
		return errors.New("data path not initialized")
	}
	if err := os.MkdirAll(filepath.Dir(s.dataPath), 0o755); err != nil {
		return err
	}
	s.data.SchemaVersion = 2
	raw, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.dataPath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.dataPath)
}

func newID(prefix string) string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("%s_%d_%s", prefix, time.Now().UnixMilli(), hex.EncodeToString(b[:]))
}

// GetSnapshot loads and returns all persisted FlowBook data.
func (s *FlowService) GetSnapshot() (StoreSnapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return StoreSnapshot{}, err
	}
	return StoreSnapshot{
		Projects:   slices.Clone(s.data.Projects),
		Tasks:      slices.Clone(s.data.Tasks),
		Blocks:     slices.Clone(s.data.Blocks),
		Parking:    slices.Clone(s.data.Parking),
		Mistakes:   slices.Clone(s.data.Mistakes),
		Rules:      slices.Clone(s.data.Rules),
		Notes:      slices.Clone(s.data.Notes),
		Principles: slices.Clone(s.data.Principles),
		CustomTags: slices.Clone(s.data.CustomTags),
		DataPath:   s.dataPath,
	}, nil
}

// ---- Projects ----

// AddProject creates a project (e.g. a specific game or side project).
func (s *FlowService) AddProject(name, color string) (Project, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Project{}, errors.New("项目名称不能为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Project{}, err
	}
	for _, p := range s.data.Projects {
		if strings.EqualFold(p.Name, name) {
			return p, nil
		}
	}
	color = strings.TrimSpace(color)
	if color == "" {
		color = projectPalette[len(s.data.Projects)%len(projectPalette)]
	}
	p := Project{
		ID:        newID("proj"),
		Name:      name,
		Color:     color,
		CreatedAt: time.Now().Format(time.RFC3339),
	}
	s.data.Projects = append(s.data.Projects, p)
	if err := s.saveLocked(); err != nil {
		return Project{}, err
	}
	return p, nil
}

// UpdateProject renames or recolors a project.
func (s *FlowService) UpdateProject(id, name, color string) (Project, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Project{}, errors.New("项目名称不能为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Project{}, err
	}
	idx := slices.IndexFunc(s.data.Projects, func(p Project) bool { return p.ID == id })
	if idx < 0 {
		return Project{}, errors.New("未找到该项目")
	}
	s.data.Projects[idx].Name = name
	if strings.TrimSpace(color) != "" {
		s.data.Projects[idx].Color = strings.TrimSpace(color)
	}
	if err := s.saveLocked(); err != nil {
		return Project{}, err
	}
	return s.data.Projects[idx], nil
}

// SetProjectArchived toggles whether a project is archived (hidden from the top bar, history preserved).
func (s *FlowService) SetProjectArchived(id string, archived bool) (Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Project{}, err
	}
	idx := slices.IndexFunc(s.data.Projects, func(p Project) bool { return p.ID == id })
	if idx < 0 {
		return Project{}, errors.New("未找到该项目")
	}
	s.data.Projects[idx].Archived = archived
	if err := s.saveLocked(); err != nil {
		return Project{}, err
	}
	return s.data.Projects[idx], nil
}

// DeleteProject removes a project and unassigns its references (keeping all tasks/ideas/blocks intact).
func (s *FlowService) DeleteProject(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return err
	}
	s.data.Projects = slices.DeleteFunc(s.data.Projects, func(p Project) bool { return p.ID == id })
	for i := range s.data.Tasks {
		if s.data.Tasks[i].ProjectID == id {
			s.data.Tasks[i].ProjectID = ""
		}
	}
	for i := range s.data.Blocks {
		if s.data.Blocks[i].ProjectID == id {
			s.data.Blocks[i].ProjectID = ""
		}
	}
	for i := range s.data.Parking {
		if s.data.Parking[i].ProjectID == id {
			s.data.Parking[i].ProjectID = ""
		}
	}
	for i := range s.data.Mistakes {
		if s.data.Mistakes[i].ProjectID == id {
			s.data.Mistakes[i].ProjectID = ""
		}
	}
	for i := range s.data.Principles {
		if s.data.Principles[i].ProjectID == id {
			s.data.Principles[i].ProjectID = ""
		}
	}
	return s.saveLocked()
}

// ---- Tasks ----

// AddTask creates a new task (or nested sub-task when parentID != "") for a given YYYY-MM-DD date.
func (s *FlowService) AddTask(date, title string, isMain bool, status TaskStatus, anchor, projectID, parentID string) (Task, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		return Task{}, errors.New("任务标题不能为空")
	}
	if date == "" {
		date = time.Now().Format("2006-01-02")
	}
	if status == "" {
		status = TaskStatusTodo
	}
	parentID = strings.TrimSpace(parentID)
	projectID = strings.TrimSpace(projectID)

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Task{}, err
	}

	if parentID != "" {
		pIdx := slices.IndexFunc(s.data.Tasks, func(t Task) bool { return t.ID == parentID })
		if pIdx < 0 {
			return Task{}, errors.New("未找到父任务")
		}
		if projectID == "" {
			projectID = s.data.Tasks[pIdx].ProjectID
		}
		date = s.data.Tasks[pIdx].Date
	}

	now := time.Now().Format(time.RFC3339)
	maxOrd := -1
	for i := range s.data.Tasks {
		if s.data.Tasks[i].Date == date {
			if s.data.Tasks[i].ParentID == parentID && s.data.Tasks[i].Order > maxOrd {
				maxOrd = s.data.Tasks[i].Order
			}
			if status == TaskStatusFocus && s.data.Tasks[i].Status == TaskStatusFocus {
				s.data.Tasks[i].Status = TaskStatusTodo
				s.data.Tasks[i].UpdatedAt = now
			}
		}
	}

	t := Task{
		ID:        newID("task"),
		ParentID:  parentID,
		Date:      date,
		Title:     title,
		IsMain:    isMain,
		Status:    status,
		Anchor:    strings.TrimSpace(anchor),
		ProjectID: projectID,
		Order:     maxOrd + 1,
		CreatedAt: now,
		UpdatedAt: now,
	}
	s.data.Tasks = append(s.data.Tasks, t)
	if err := s.saveLocked(); err != nil {
		return Task{}, err
	}
	return t, nil
}

// UpdateTask modifies a task's title, main-line flag, status, recovery anchor, or project.
func (s *FlowService) UpdateTask(id, title string, isMain bool, status TaskStatus, anchor, projectID string) (Task, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		return Task{}, errors.New("任务标题不能为空")
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Task{}, err
	}

	idx := slices.IndexFunc(s.data.Tasks, func(t Task) bool { return t.ID == id })
	if idx < 0 {
		return Task{}, errors.New("未找到对应任务")
	}

	now := time.Now().Format(time.RFC3339)
	targetDate := s.data.Tasks[idx].Date
	if status == TaskStatusFocus {
		for i := range s.data.Tasks {
			if i != idx && s.data.Tasks[i].Date == targetDate && s.data.Tasks[i].Status == TaskStatusFocus {
				s.data.Tasks[i].Status = TaskStatusTodo
				s.data.Tasks[i].UpdatedAt = now
			}
		}
	}

	s.data.Tasks[idx].Title = title
	s.data.Tasks[idx].IsMain = isMain
	s.data.Tasks[idx].Status = status
	s.data.Tasks[idx].Anchor = strings.TrimSpace(anchor)
	s.data.Tasks[idx].ProjectID = strings.TrimSpace(projectID)
	s.data.Tasks[idx].UpdatedAt = now

	if err := s.saveLocked(); err != nil {
		return Task{}, err
	}
	return s.data.Tasks[idx], nil
}

// ReorderTasks updates the display order of tasks according to the provided ID list.
func (s *FlowService) ReorderTasks(ids []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return err
	}
	orderMap := make(map[string]int, len(ids))
	for i, id := range ids {
		orderMap[id] = i
	}
	for i := range s.data.Tasks {
		if ord, ok := orderMap[s.data.Tasks[i].ID]; ok {
			s.data.Tasks[i].Order = ord
		}
	}
	return s.saveLocked()
}

// SetTaskParent nests a task under parentID (or moves it to root when parentID == "").
func (s *FlowService) SetTaskParent(id, parentID string) (Task, error) {
	parentID = strings.TrimSpace(parentID)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Task{}, err
	}
	idx := slices.IndexFunc(s.data.Tasks, func(t Task) bool { return t.ID == id })
	if idx < 0 {
		return Task{}, errors.New("未找到对应任务")
	}
	if parentID == id {
		return Task{}, errors.New("不能将任务设为自身的子任务")
	}
	if parentID != "" {
		// Prevent cycles by walking upward from parentID.
		cur := parentID
		seen := map[string]bool{id: true}
		for cur != "" {
			if seen[cur] {
				return Task{}, errors.New("不能形成循环嵌套")
			}
			seen[cur] = true
			pIdx := slices.IndexFunc(s.data.Tasks, func(t Task) bool { return t.ID == cur })
			if pIdx < 0 {
				return Task{}, errors.New("未找到目标父任务")
			}
			cur = s.data.Tasks[pIdx].ParentID
		}
	}

	targetDate := s.data.Tasks[idx].Date
	maxOrd := -1
	for _, t := range s.data.Tasks {
		if t.Date == targetDate && t.ParentID == parentID && t.ID != id && t.Order > maxOrd {
			maxOrd = t.Order
		}
	}

	s.data.Tasks[idx].ParentID = parentID
	s.data.Tasks[idx].Order = maxOrd + 1
	s.data.Tasks[idx].UpdatedAt = time.Now().Format(time.RFC3339)
	if err := s.saveLocked(); err != nil {
		return Task{}, err
	}
	return s.data.Tasks[idx], nil
}

// DeleteTask removes a task and all of its nested sub-tasks by ID.
func (s *FlowService) DeleteTask(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return err
	}
	toDelete := map[string]bool{id: true}
	changed := true
	for changed {
		changed = false
		for _, t := range s.data.Tasks {
			if t.ParentID != "" && toDelete[t.ParentID] && !toDelete[t.ID] {
				toDelete[t.ID] = true
				changed = true
			}
		}
	}
	before := len(s.data.Tasks)
	s.data.Tasks = slices.DeleteFunc(s.data.Tasks, func(t Task) bool { return toDelete[t.ID] })
	if len(s.data.Tasks) == before {
		return errors.New("未找到对应任务")
	}
	return s.saveLocked()
}

// ---- Draggable Markdown Note Blocks ----

// SaveBlock creates a new Markdown block (when id == "") or updates an existing block.
// When creating with afterID != "", the new block is inserted right after afterID among siblings under parentID.
func (s *FlowService) SaveBlock(id, date, content, projectID, afterID, parentID string) (NoteBlock, error) {
	if date == "" {
		date = time.Now().Format("2006-01-02")
	}
	parentID = strings.TrimSpace(parentID)
	projectID = strings.TrimSpace(projectID)

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return NoteBlock{}, err
	}

	now := time.Now().Format(time.RFC3339)
	if id != "" {
		idx := slices.IndexFunc(s.data.Blocks, func(b NoteBlock) bool { return b.ID == id })
		if idx < 0 {
			return NoteBlock{}, errors.New("未找到对应区块")
		}
		s.data.Blocks[idx].Content = content
		s.data.Blocks[idx].ProjectID = projectID
		s.data.Blocks[idx].UpdatedAt = now
		if err := s.saveLocked(); err != nil {
			return NoteBlock{}, err
		}
		return s.data.Blocks[idx], nil
	}

	if parentID != "" {
		pIdx := slices.IndexFunc(s.data.Blocks, func(b NoteBlock) bool { return b.ID == parentID })
		if pIdx < 0 {
			return NoteBlock{}, errors.New("未找到父区块")
		}
		date = s.data.Blocks[pIdx].Date
		if projectID == "" {
			projectID = s.data.Blocks[pIdx].ProjectID
		}
	}

	// Collect sibling blocks (same date & parentID) sorted by Order to compute insertion index cleanly.
	var siblingIndices []int
	for i, b := range s.data.Blocks {
		if b.Date == date && b.ParentID == parentID {
			siblingIndices = append(siblingIndices, i)
		}
	}
	sort.Slice(siblingIndices, func(i, j int) bool {
		return s.data.Blocks[siblingIndices[i]].Order < s.data.Blocks[siblingIndices[j]].Order
	})

	insertPos := len(siblingIndices)
	if afterID != "" {
		for pos, idx := range siblingIndices {
			if s.data.Blocks[idx].ID == afterID {
				insertPos = pos + 1
				break
			}
		}
	}

	blk := NoteBlock{
		ID:        newID("blk"),
		ParentID:  parentID,
		Date:      date,
		ProjectID: projectID,
		Content:   content,
		Order:     insertPos,
		CreatedAt: now,
		UpdatedAt: now,
	}

	for pos, idx := range siblingIndices {
		if pos >= insertPos {
			s.data.Blocks[idx].Order = pos + 1
		} else {
			s.data.Blocks[idx].Order = pos
		}
	}
	s.data.Blocks = append(s.data.Blocks, blk)
	if err := s.saveLocked(); err != nil {
		return NoteBlock{}, err
	}
	return blk, nil
}

// SetBlockParent nests a Markdown block under parentID (or promotes it to root when parentID == "").
func (s *FlowService) SetBlockParent(id, parentID string) (NoteBlock, error) {
	parentID = strings.TrimSpace(parentID)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return NoteBlock{}, err
	}
	idx := slices.IndexFunc(s.data.Blocks, func(b NoteBlock) bool { return b.ID == id })
	if idx < 0 {
		return NoteBlock{}, errors.New("未找到对应区块")
	}
	if parentID == id {
		return NoteBlock{}, errors.New("不能将区块设为自身的子区块")
	}
	if parentID != "" {
		cur := parentID
		seen := map[string]bool{id: true}
		for cur != "" {
			if seen[cur] {
				return NoteBlock{}, errors.New("不能形成循环嵌套")
			}
			seen[cur] = true
			pIdx := slices.IndexFunc(s.data.Blocks, func(b NoteBlock) bool { return b.ID == cur })
			if pIdx < 0 {
				return NoteBlock{}, errors.New("未找到目标父区块")
			}
			cur = s.data.Blocks[pIdx].ParentID
		}
	}

	targetDate := s.data.Blocks[idx].Date
	maxOrd := -1
	for _, b := range s.data.Blocks {
		if b.Date == targetDate && b.ParentID == parentID && b.ID != id && b.Order > maxOrd {
			maxOrd = b.Order
		}
	}
	s.data.Blocks[idx].ParentID = parentID
	s.data.Blocks[idx].Order = maxOrd + 1
	s.data.Blocks[idx].UpdatedAt = time.Now().Format(time.RFC3339)
	if err := s.saveLocked(); err != nil {
		return NoteBlock{}, err
	}
	return s.data.Blocks[idx], nil
}

// ReorderBlocks updates the order of Markdown blocks.
func (s *FlowService) ReorderBlocks(ids []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return err
	}
	orderMap := make(map[string]int, len(ids))
	for i, id := range ids {
		orderMap[id] = i
	}
	for i := range s.data.Blocks {
		if ord, ok := orderMap[s.data.Blocks[i].ID]; ok {
			s.data.Blocks[i].Order = ord
		}
	}
	return s.saveLocked()
}

// DeleteBlock removes a Markdown block and all of its nested child blocks.
func (s *FlowService) DeleteBlock(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return err
	}
	toDelete := map[string]bool{id: true}
	changed := true
	for changed {
		changed = false
		for _, b := range s.data.Blocks {
			if b.ParentID != "" && toDelete[b.ParentID] && !toDelete[b.ID] {
				toDelete[b.ID] = true
				changed = true
			}
		}
	}
	s.data.Blocks = slices.DeleteFunc(s.data.Blocks, func(b NoteBlock) bool { return toDelete[b.ID] })
	return s.saveLocked()
}

// ---- Parking Lot ----

// AddParking captures a stray idea into the parking lot with an optional project.
func (s *FlowService) AddParking(content, projectID string) (ParkingItem, error) {
	content = strings.TrimSpace(content)
	if content == "" {
		return ParkingItem{}, errors.New("暂存内容不能为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return ParkingItem{}, err
	}
	// Put newest at top (Order 0) and shift existing down.
	for i := range s.data.Parking {
		s.data.Parking[i].Order++
	}
	item := ParkingItem{
		ID:        newID("park"),
		Content:   content,
		ProjectID: strings.TrimSpace(projectID),
		Order:     0,
		CreatedAt: time.Now().Format(time.RFC3339),
	}
	s.data.Parking = append([]ParkingItem{item}, s.data.Parking...)
	if err := s.saveLocked(); err != nil {
		return ParkingItem{}, err
	}
	return item, nil
}

// UpdateParking updates a parking idea's content and project assignment.
func (s *FlowService) UpdateParking(id, content, projectID string) (ParkingItem, error) {
	content = strings.TrimSpace(content)
	if content == "" {
		return ParkingItem{}, errors.New("暂存内容不能为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return ParkingItem{}, err
	}
	idx := slices.IndexFunc(s.data.Parking, func(p ParkingItem) bool { return p.ID == id })
	if idx < 0 {
		return ParkingItem{}, errors.New("未找到该暂存想法")
	}
	s.data.Parking[idx].Content = content
	s.data.Parking[idx].ProjectID = strings.TrimSpace(projectID)
	if err := s.saveLocked(); err != nil {
		return ParkingItem{}, err
	}
	return s.data.Parking[idx], nil
}

// UpdateParkingProject changes which project a parking idea belongs to.
func (s *FlowService) UpdateParkingProject(id, projectID string) (ParkingItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return ParkingItem{}, err
	}
	idx := slices.IndexFunc(s.data.Parking, func(p ParkingItem) bool { return p.ID == id })
	if idx < 0 {
		return ParkingItem{}, errors.New("未找到该暂存想法")
	}
	s.data.Parking[idx].ProjectID = strings.TrimSpace(projectID)
	if err := s.saveLocked(); err != nil {
		return ParkingItem{}, err
	}
	return s.data.Parking[idx], nil
}

// ReorderParking updates the order of parking lot ideas.
func (s *FlowService) ReorderParking(ids []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return err
	}
	orderMap := make(map[string]int, len(ids))
	for i, id := range ids {
		orderMap[id] = i
	}
	for i := range s.data.Parking {
		if ord, ok := orderMap[s.data.Parking[i].ID]; ok {
			s.data.Parking[i].Order = ord
		}
	}
	return s.saveLocked()
}

// PromoteParking converts a parking lot idea into a task on targetDate, keeping its ProjectID.
func (s *FlowService) PromoteParking(id, targetDate string, isMain bool) (Task, error) {
	if targetDate == "" {
		targetDate = time.Now().Format("2006-01-02")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Task{}, err
	}
	idx := slices.IndexFunc(s.data.Parking, func(p ParkingItem) bool { return p.ID == id })
	if idx < 0 {
		return Task{}, errors.New("未找到该暂存想法")
	}
	maxOrd := -1
	for _, tk := range s.data.Tasks {
		if tk.Date == targetDate && tk.Order > maxOrd {
			maxOrd = tk.Order
		}
	}
	now := time.Now().Format(time.RFC3339)
	t := Task{
		ID:        newID("task"),
		Date:      targetDate,
		Title:     s.data.Parking[idx].Content,
		IsMain:    isMain,
		Status:    TaskStatusTodo,
		ProjectID: s.data.Parking[idx].ProjectID,
		Order:     maxOrd + 1,
		CreatedAt: now,
		UpdatedAt: now,
	}
	s.data.Tasks = append(s.data.Tasks, t)
	s.data.Parking[idx].Archived = true
	if err := s.saveLocked(); err != nil {
		return Task{}, err
	}
	return t, nil
}

// ArchiveParking marks a parking item archived or restores it.
func (s *FlowService) ArchiveParking(id string, archived bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return err
	}
	idx := slices.IndexFunc(s.data.Parking, func(p ParkingItem) bool { return p.ID == id })
	if idx < 0 {
		return errors.New("未找到该暂存想法")
	}
	s.data.Parking[idx].Archived = archived
	return s.saveLocked()
}

// DeleteParking permanently removes a parking item.
func (s *FlowService) DeleteParking(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return err
	}
	s.data.Parking = slices.DeleteFunc(s.data.Parking, func(p ParkingItem) bool { return p.ID == id })
	return s.saveLocked()
}

// ---- Mistakes & Custom Tags ----

// AddMistake logs a daily thought ("insight") or pitfall/correction ("issue").
func (s *FlowService) AddMistake(date, kind, summary, tag, fixAction, taskID, projectID string) (Mistake, error) {
	summary = strings.TrimSpace(summary)
	if summary == "" {
		return Mistake{}, errors.New("请输入要记录的内容")
	}
	kind = strings.TrimSpace(kind)
	if kind != "insight" && kind != "issue" {
		kind = "issue"
	}
	tag = strings.TrimSpace(tag)
	if tag == "" {
		tag = "未分类"
	}
	if date == "" {
		date = time.Now().Format("2006-01-02")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Mistake{}, err
	}
	m := Mistake{
		ID:        newID("err"),
		Date:      date,
		Kind:      kind,
		Summary:   summary,
		Tag:       tag,
		FixAction: strings.TrimSpace(fixAction),
		TaskID:    strings.TrimSpace(taskID),
		ProjectID: strings.TrimSpace(projectID),
		CreatedAt: time.Now().Format(time.RFC3339),
	}
	s.data.Mistakes = append([]Mistake{m}, s.data.Mistakes...)
	if tag != "" && tag != "未分类" && !slices.Contains(s.data.CustomTags, tag) {
		s.data.CustomTags = append(s.data.CustomTags, tag)
	}
	if err := s.saveLocked(); err != nil {
		return Mistake{}, err
	}
	return m, nil
}

// AddCustomTag saves a user-defined mistake tag.
func (s *FlowService) AddCustomTag(tag string) ([]string, error) {
	tag = strings.TrimSpace(strings.TrimPrefix(tag, "#"))
	if tag == "" {
		return nil, errors.New("标签名不能为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return nil, err
	}
	if !slices.Contains(s.data.CustomTags, tag) {
		s.data.CustomTags = append(s.data.CustomTags, tag)
		if err := s.saveLocked(); err != nil {
			return nil, err
		}
	}
	return slices.Clone(s.data.CustomTags), nil
}

// DeleteCustomTag removes a user-defined tag from the quick-pick list.
func (s *FlowService) DeleteCustomTag(tag string) ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return nil, err
	}
	s.data.CustomTags = slices.DeleteFunc(s.data.CustomTags, func(t string) bool { return t == tag })
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return slices.Clone(s.data.CustomTags), nil
}

// UpdateMistake updates a reflection entry's content, kind, tag, or project.
func (s *FlowService) UpdateMistake(id, kind, summary, tag, projectID string) (Mistake, error) {
	summary = strings.TrimSpace(summary)
	if summary == "" {
		return Mistake{}, errors.New("内容不能为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Mistake{}, err
	}
	idx := slices.IndexFunc(s.data.Mistakes, func(m Mistake) bool { return m.ID == id })
	if idx < 0 {
		return Mistake{}, errors.New("未找到对应记录")
	}
	if kind == "insight" || kind == "issue" {
		s.data.Mistakes[idx].Kind = kind
	}
	s.data.Mistakes[idx].Summary = summary
	if strings.TrimSpace(tag) != "" {
		s.data.Mistakes[idx].Tag = strings.TrimSpace(tag)
	}
	s.data.Mistakes[idx].ProjectID = strings.TrimSpace(projectID)
	if err := s.saveLocked(); err != nil {
		return Mistake{}, err
	}
	return s.data.Mistakes[idx], nil
}

// DeleteMistake removes a mistake log entry.
func (s *FlowService) DeleteMistake(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return err
	}
	s.data.Mistakes = slices.DeleteFunc(s.data.Mistakes, func(m Mistake) bool { return m.ID == id })
	return s.saveLocked()
}

// ---- Rules ----

// AddRule creates a personal anti-error guardrail rule.
func (s *FlowService) AddRule(title, tag string, active bool) (Rule, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		return Rule{}, errors.New("防错规则内容不能为空")
	}
	tag = strings.TrimSpace(tag)
	if tag == "" {
		tag = "通用"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Rule{}, err
	}
	r := Rule{
		ID:        newID("rule"),
		Title:     title,
		Tag:       tag,
		Active:    active,
		CreatedAt: time.Now().Format(time.RFC3339),
	}
	s.data.Rules = append([]Rule{r}, s.data.Rules...)
	if err := s.saveLocked(); err != nil {
		return Rule{}, err
	}
	return r, nil
}

// ToggleRuleActive toggles whether a rule is active.
func (s *FlowService) ToggleRuleActive(id string) (Rule, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Rule{}, err
	}
	idx := slices.IndexFunc(s.data.Rules, func(r Rule) bool { return r.ID == id })
	if idx < 0 {
		return Rule{}, errors.New("未找到对应规则")
	}
	s.data.Rules[idx].Active = !s.data.Rules[idx].Active
	if s.data.Rules[idx].Active {
		s.data.Rules[idx].Graduated = false
	}
	if err := s.saveLocked(); err != nil {
		return Rule{}, err
	}
	return s.data.Rules[idx], nil
}

// CheckRuleToday records whether the user kept or broke a guardrail on a given date.
func (s *FlowService) CheckRuleToday(id, date string, kept bool) (Rule, error) {
	if date == "" {
		date = time.Now().Format("2006-01-02")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Rule{}, err
	}
	idx := slices.IndexFunc(s.data.Rules, func(r Rule) bool { return r.ID == id })
	if idx < 0 {
		return Rule{}, errors.New("未找到对应规则")
	}
	r := &s.data.Rules[idx]
	if kept {
		if r.LastCheckedDate != date || r.LastOutcome != "kept" {
			r.Streak++
		}
		r.LastOutcome = "kept"
	} else {
		r.Streak = 0
		r.LastOutcome = "broken"
	}
	r.LastCheckedDate = date
	if err := s.saveLocked(); err != nil {
		return Rule{}, err
	}
	return *r, nil
}

// ToggleRuleGraduated marks a rule as internalized (graduated) or reactivates it.
func (s *FlowService) ToggleRuleGraduated(id string) (Rule, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return Rule{}, err
	}
	idx := slices.IndexFunc(s.data.Rules, func(r Rule) bool { return r.ID == id })
	if idx < 0 {
		return Rule{}, errors.New("未找到对应规则")
	}
	s.data.Rules[idx].Graduated = !s.data.Rules[idx].Graduated
	if s.data.Rules[idx].Graduated {
		s.data.Rules[idx].Active = false
	}
	if err := s.saveLocked(); err != nil {
		return Rule{}, err
	}
	return s.data.Rules[idx], nil
}

// DeleteRule removes a guardrail rule.
func (s *FlowService) DeleteRule(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return err
	}
	s.data.Rules = slices.DeleteFunc(s.data.Rules, func(r Rule) bool { return r.ID == id })
	return s.saveLocked()
}

// ---- Notes & Export ----

// SaveNote saves or updates a weekly or monthly reflection note.
func (s *FlowService) SaveNote(key, content string) (NoteEntry, error) {
	key = strings.TrimSpace(key)
	if key == "" {
		return NoteEntry{}, errors.New("note key required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return NoteEntry{}, err
	}
	entry := NoteEntry{
		Key:       key,
		Content:   content,
		UpdatedAt: time.Now().Format(time.RFC3339),
	}
	idx := slices.IndexFunc(s.data.Notes, func(n NoteEntry) bool { return n.Key == key })
	if idx >= 0 {
		s.data.Notes[idx] = entry
	} else {
		s.data.Notes = append(s.data.Notes, entry)
	}
	if err := s.saveLocked(); err != nil {
		return NoteEntry{}, err
	}
	return entry, nil
}

// ExportReviewMarkdown builds a structured Markdown summary for a date range [startDate, endDate] inclusive.
func (s *FlowService) ExportReviewMarkdown(title, startDate, endDate, noteKey string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureLoadedLocked(); err != nil {
		return "", err
	}

	projNames := map[string]string{}
	for _, p := range s.data.Projects {
		projNames[p.ID] = p.Name
	}

	var tasks []Task
	var mainTotal, mainDone, allDone int
	projTaskCounts := map[string][2]int{} // [done, total]
	for _, t := range s.data.Tasks {
		if t.Date >= startDate && t.Date <= endDate {
			tasks = append(tasks, t)
			if t.IsMain {
				mainTotal++
				if t.Status == TaskStatusDone {
					mainDone++
				}
			}
			if t.Status == TaskStatusDone {
				allDone++
			}
			pName := "未归类"
			if name, ok := projNames[t.ProjectID]; ok {
				pName = name
			}
			pair := projTaskCounts[pName]
			pair[1]++
			if t.Status == TaskStatusDone {
				pair[0]++
			}
			projTaskCounts[pName] = pair
		}
	}

	var insights []Mistake
	var issues []Mistake
	tagCounts := map[string]int{}
	for _, m := range s.data.Mistakes {
		if m.Date >= startDate && m.Date <= endDate {
			if m.Kind == "insight" {
				insights = append(insights, m)
			} else {
				issues = append(issues, m)
				tagCounts[m.Tag]++
			}
		}
	}

	type tagStat struct {
		Tag   string
		Count int
	}
	var ranked []tagStat
	for k, v := range tagCounts {
		ranked = append(ranked, tagStat{Tag: k, Count: v})
	}
	sort.Slice(ranked, func(i, j int) bool {
		if ranked[i].Count != ranked[j].Count {
			return ranked[i].Count > ranked[j].Count
		}
		return ranked[i].Tag < ranked[j].Tag
	})

	var noteText string
	for _, n := range s.data.Notes {
		if n.Key == noteKey {
			noteText = strings.TrimSpace(n.Content)
			break
		}
	}

	var b strings.Builder
	fmt.Fprintf(&b, "# FlowBook 复盘报告：%s (%s ~ %s)\n\n", title, startDate, endDate)
	fmt.Fprintf(&b, "## 一、执行概览\n")
	fmt.Fprintf(&b, "- 主线目标完成：%d / %d\n", mainDone, mainTotal)
	fmt.Fprintf(&b, "- 思考沉淀：%d 条 · 纠偏记录：%d 条\n\n", len(insights), len(issues))

	if len(projTaskCounts) > 0 {
		fmt.Fprintf(&b, "## 二、各项目进展\n")
		var pKeys []string
		for k := range projTaskCounts {
			pKeys = append(pKeys, k)
		}
		sort.Strings(pKeys)
		for _, k := range pKeys {
			pair := projTaskCounts[k]
			fmt.Fprintf(&b, "- 【%s】：完成 %d / %d\n", k, pair[0], pair[1])
		}
		fmt.Fprintf(&b, "\n")
	}

	if len(insights) > 0 {
		fmt.Fprintf(&b, "## 三、有价值的思考\n")
		for _, m := range insights {
			prefix := ""
			if name, ok := projNames[m.ProjectID]; ok {
				prefix = fmt.Sprintf("[%s] ", name)
			}
			fmt.Fprintf(&b, "- [%s] %s#%s %s\n", m.Date, prefix, m.Tag, m.Summary)
		}
		fmt.Fprintf(&b, "\n")
	}

	fmt.Fprintf(&b, "## 四、纠偏记录与高频标签\n")
	if len(ranked) > 0 {
		for _, item := range ranked {
			fmt.Fprintf(&b, "- #%s：%d 次\n", item.Tag, item.Count)
		}
	}
	if len(issues) == 0 {
		fmt.Fprintf(&b, "- 无\n\n")
	} else {
		for _, m := range issues {
			prefix := ""
			if name, ok := projNames[m.ProjectID]; ok {
				prefix = fmt.Sprintf("[%s] ", name)
			}
			fmt.Fprintf(&b, "- [%s] %s#%s %s\n", m.Date, prefix, m.Tag, m.Summary)
		}
		fmt.Fprintf(&b, "\n")
	}

	if noteText != "" {
		fmt.Fprintf(&b, "## 五、总结补充\n%s\n\n", noteText)
	}

	return b.String(), nil
}

// ---- Principles / Methodology Sticky Cards ----

func (s *FlowService) notifyPrinciples(id string, deleted bool) {
	s.mu.Lock()
	fn := s.onPrinciplesChanged
	s.mu.Unlock()
	if fn != nil {
		fn(id, deleted)
	}
}

// SavePrinciple creates a new methodology card (when id == "") or updates an existing card.
func (s *FlowService) SavePrinciple(id, title, content, color, projectID string) (PrincipleCard, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		title = "未命名方法论"
	}
	color = strings.TrimSpace(color)
	if color == "" {
		color = "yellow"
	}
	projectID = strings.TrimSpace(projectID)

	s.mu.Lock()
	if err := s.ensureLoadedLocked(); err != nil {
		s.mu.Unlock()
		return PrincipleCard{}, err
	}
	now := time.Now().Format(time.RFC3339)

	if id != "" {
		idx := slices.IndexFunc(s.data.Principles, func(c PrincipleCard) bool { return c.ID == id })
		if idx < 0 {
			s.mu.Unlock()
			return PrincipleCard{}, errors.New("未找到对应方法论卡片")
		}
		s.data.Principles[idx].Title = title
		s.data.Principles[idx].Content = content
		s.data.Principles[idx].Color = color
		s.data.Principles[idx].ProjectID = projectID
		s.data.Principles[idx].UpdatedAt = now
		card := s.data.Principles[idx]
		err := s.saveLocked()
		s.mu.Unlock()
		if err != nil {
			return PrincipleCard{}, err
		}
		s.notifyPrinciples(card.ID, false)
		return card, nil
	}

	maxOrd := -1
	for _, c := range s.data.Principles {
		if c.Order > maxOrd {
			maxOrd = c.Order
		}
	}
	card := PrincipleCard{
		ID:        newID("prin"),
		Title:     title,
		Content:   content,
		Color:     color,
		ProjectID: projectID,
		Order:     maxOrd + 1,
		CreatedAt: now,
		UpdatedAt: now,
	}
	s.data.Principles = append(s.data.Principles, card)
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return PrincipleCard{}, err
	}
	s.notifyPrinciples(card.ID, false)
	return card, nil
}

// AppendToPrinciple appends a bullet line to an existing methodology card.
func (s *FlowService) AppendToPrinciple(id, line string) (PrincipleCard, error) {
	line = strings.TrimSpace(line)
	if line == "" {
		return PrincipleCard{}, errors.New("追加内容不能为空")
	}
	s.mu.Lock()
	if err := s.ensureLoadedLocked(); err != nil {
		s.mu.Unlock()
		return PrincipleCard{}, err
	}
	idx := slices.IndexFunc(s.data.Principles, func(c PrincipleCard) bool { return c.ID == id })
	if idx < 0 {
		s.mu.Unlock()
		return PrincipleCard{}, errors.New("未找到对应方法论卡片")
	}
	existing := strings.TrimRight(s.data.Principles[idx].Content, "\r\n")
	if !strings.HasPrefix(line, "-") && !strings.HasPrefix(line, "*") && !strings.HasPrefix(line, "#") {
		line = "- " + line
	}
	if existing == "" {
		s.data.Principles[idx].Content = line
	} else {
		s.data.Principles[idx].Content = existing + "\n" + line
	}
	s.data.Principles[idx].UpdatedAt = time.Now().Format(time.RFC3339)
	card := s.data.Principles[idx]
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return PrincipleCard{}, err
	}
	s.notifyPrinciples(card.ID, false)
	return card, nil
}

// ReorderPrinciples updates the display order of methodology cards.
func (s *FlowService) ReorderPrinciples(ids []string) error {
	s.mu.Lock()
	if err := s.ensureLoadedLocked(); err != nil {
		s.mu.Unlock()
		return err
	}
	orderMap := make(map[string]int, len(ids))
	for i, id := range ids {
		orderMap[id] = i
	}
	for i := range s.data.Principles {
		if ord, ok := orderMap[s.data.Principles[i].ID]; ok {
			s.data.Principles[i].Order = ord
		}
	}
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}
	s.notifyPrinciples("", false)
	return nil
}

// DeletePrinciple removes a methodology card by ID.
func (s *FlowService) DeletePrinciple(id string) error {
	s.mu.Lock()
	if err := s.ensureLoadedLocked(); err != nil {
		s.mu.Unlock()
		return err
	}
	before := len(s.data.Principles)
	s.data.Principles = slices.DeleteFunc(s.data.Principles, func(c PrincipleCard) bool { return c.ID == id })
	if len(s.data.Principles) == before {
		s.mu.Unlock()
		return errors.New("未找到对应方法论卡片")
	}
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}
	s.notifyPrinciples(id, true)
	return nil
}

// OpenDataFolder opens the local directory containing flowbook-data.json in Explorer/Finder.
func (s *FlowService) OpenDataFolder() error {
	s.mu.Lock()
	if err := s.ensureLoadedLocked(); err != nil {
		s.mu.Unlock()
		return err
	}
	path := s.dataPath
	s.mu.Unlock()
	mygo.Shell.ShowItemInFolder(path)
	return nil
}
