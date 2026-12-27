package main

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestFlowServiceWorkflow(t *testing.T) {
	tmpDir := t.TempDir()
	mygo.App.SetPath(mygo.PathUserData, tmpDir)

	svc := NewFlowService()
	snap, err := svc.GetSnapshot()
	if err != nil {
		t.Fatalf("GetSnapshot failed: %v", err)
	}
	if snap.DataPath != filepath.Join(tmpDir, "flowbook-data.json") {
		t.Fatalf("unexpected data path: %s", snap.DataPath)
	}

	// Create projects (e.g., two games).
	projA, err := svc.AddProject("肉鸽卡牌", "#3b82f6")
	if err != nil {
		t.Fatalf("AddProject failed: %v", err)
	}
	projB, err := svc.AddProject("弹幕射击", "#10b981")
	if err != nil {
		t.Fatalf("AddProject B failed: %v", err)
	}

	// Only one task should remain in "focus" status per day.
	t1, err := svc.AddTask("2026-12-27", "实现战斗结算管线", true, TaskStatusFocus, "", projA.ID, "")
	if err != nil {
		t.Fatalf("AddTask t1 failed: %v", err)
	}
	sub1, err := svc.AddTask("2026-12-27", "编写 Buff 优先级测试", false, TaskStatusTodo, "", "", t1.ID)
	if err != nil || sub1.ParentID != t1.ID || sub1.ProjectID != projA.ID {
		t.Fatalf("AddTask sub1 failed: err=%v sub=%+v", err, sub1)
	}
	t2, err := svc.AddTask("2026-12-27", "优化弹幕对象池", true, TaskStatusFocus, "", projB.ID, "")
	if err != nil {
		t.Fatalf("AddTask t2 failed: %v", err)
	}
	// Cycle guard check
	if _, err := svc.SetTaskParent(t1.ID, sub1.ID); err == nil {
		t.Fatalf("expected cycle error when nesting parent under child")
	}
	if err := svc.ReorderTasks([]string{t2.ID, t1.ID}); err != nil {
		t.Fatalf("ReorderTasks failed: %v", err)
	}

	// Markdown blocks: add, nest child, insert after, reorder.
	b1, err := svc.SaveBlock("", "2026-12-27", "# 战斗状态机拆解", projA.ID, "", "")
	if err != nil {
		t.Fatalf("SaveBlock b1 failed: %v", err)
	}
	b1Child, err := svc.SaveBlock("", "2026-12-27", "- [ ] 子区块：结算顺序", "", "", b1.ID)
	if err != nil || b1Child.ParentID != b1.ID || b1Child.ProjectID != projA.ID {
		t.Fatalf("SaveBlock b1Child failed: err=%v blk=%+v", err, b1Child)
	}
	b2, err := svc.SaveBlock("", "2026-12-27", "- [ ] 检查 Buff 触发顺序", projA.ID, b1.ID, "")
	if err != nil {
		t.Fatalf("SaveBlock b2 failed: %v", err)
	}
	if _, err := svc.SetBlockParent(b1.ID, b1Child.ID); err == nil {
		t.Fatalf("expected cycle error when nesting parent block under child")
	}
	if err := svc.ReorderBlocks([]string{b2.ID, b1.ID}); err != nil {
		t.Fatalf("ReorderBlocks failed: %v", err)
	}

	// Parking lot with project, promote keeps ProjectID.
	p, err := svc.AddParking("加入 Boss 阶段转场音效", projB.ID)
	if err != nil {
		t.Fatalf("AddParking failed: %v", err)
	}
	promoted, err := svc.PromoteParking(p.ID, "2026-12-27", true)
	if err != nil || promoted.ProjectID != projB.ID {
		t.Fatalf("PromoteParking failed: err=%v proj=%s", err, promoted.ProjectID)
	}

	// Insight + issue reflection & custom tag & review export with project breakdown.
	if _, err := svc.AddMistake("2026-12-27", "insight", "把伤害结算拆成纯函数管线后更好测试", "架构设计", "", t1.ID, projA.ID); err != nil {
		t.Fatalf("AddMistake insight failed: %v", err)
	}
	if _, err := svc.AddMistake("2026-12-27", "issue", "等生成时切去改另一个游戏忘了原上下文", "切项目跑偏", "先写锚点", t1.ID, projA.ID); err != nil {
		t.Fatalf("AddMistake issue failed: %v", err)
	}

	md, err := svc.ExportReviewMarkdown("周总结", "2026-12-21", "2026-12-27", "week:2026-12-21")
	if err != nil {
		t.Fatalf("ExportReviewMarkdown failed: %v", err)
	}
	if !strings.Contains(md, "【肉鸽卡牌】") || !strings.Contains(md, "#切项目跑偏：1 次") || !strings.Contains(md, "有价值的思考") {
		t.Fatalf("unexpected markdown export:\n%s", md)
	}

	// Deleting a project should unassign references without deleting tasks/blocks.
	if err := svc.DeleteProject(projB.ID); err != nil {
		t.Fatalf("DeleteProject failed: %v", err)
	}

	svc2 := NewFlowService()
	snap2, err := svc2.GetSnapshot()
	if err != nil {
		t.Fatalf("reload failed: %v", err)
	}
	if len(snap2.Projects) != 1 || len(snap2.Tasks) != 4 || len(snap2.Blocks) != 3 || len(snap2.Mistakes) != 2 {
		t.Fatalf("persistence mismatch: projects=%d tasks=%d blocks=%d reflections=%d", len(snap2.Projects), len(snap2.Tasks), len(snap2.Blocks), len(snap2.Mistakes))
	}
	// Deleting parent block cascades to child blocks.
	if err := svc2.DeleteBlock(b1.ID); err != nil {
		t.Fatalf("DeleteBlock b1 failed: %v", err)
	}
	snapB, _ := svc2.GetSnapshot()
	if len(snapB.Blocks) != 1 {
		t.Fatalf("expected cascade delete to leave 1 block, got %d", len(snapB.Blocks))
	}
	// Deleting parent cascades to sub-tasks.
	if err := svc2.DeleteTask(t1.ID); err != nil {
		t.Fatalf("DeleteTask t1 failed: %v", err)
	}
	snap3, _ := svc2.GetSnapshot()
	if len(snap3.Tasks) != 2 {
		t.Fatalf("expected cascade delete to leave 2 tasks, got %d", len(snap3.Tasks))
	}

	// SaveImageBytes stores image under <PathUserData>/images and returns fbimg:// URL.
	pngHeader := []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}
	imgURL, err := svc2.SaveImageBytes("shot.png", pngHeader)
	if err != nil || !strings.HasPrefix(imgURL, "fbimg://img_") || !strings.HasSuffix(imgURL, ".png") {
		t.Fatalf("SaveImageBytes failed: err=%v url=%q", err, imgURL)
	}

	// Methodology / PrincipleCard CRUD, append, reorder, and delete.
	c1, err := svc2.SavePrinciple("", "五步法", "1. Clarify\n2. Simplify", "yellow", projA.ID)
	if err != nil || c1.Color != "yellow" || c1.ProjectID != projA.ID {
		t.Fatalf("SavePrinciple c1 failed: err=%v card=%+v", err, c1)
	}
	c2, err := svc2.SavePrinciple("", "遇到问题时", "- 尝试 ==Reframe!==", "blue", "")
	if err != nil {
		t.Fatalf("SavePrinciple c2 failed: %v", err)
	}
	c1Appended, err := svc2.AppendToPrinciple(c1.ID, "3. Optimise")
	if err != nil || !strings.Contains(c1Appended.Content, "- 3. Optimise") {
		t.Fatalf("AppendToPrinciple failed: err=%v card=%+v", err, c1Appended)
	}
	if err := svc2.ReorderPrinciples([]string{c2.ID, c1.ID}); err != nil {
		t.Fatalf("ReorderPrinciples failed: %v", err)
	}
	if err := svc2.DeletePrinciple(c2.ID); err != nil {
		t.Fatalf("DeletePrinciple failed: %v", err)
	}
	snap4, _ := svc2.GetSnapshot()
	if len(snap4.Principles) != 1 || snap4.Principles[0].ID != c1.ID {
		t.Fatalf("unexpected principles after delete: %+v", snap4.Principles)
	}
}
