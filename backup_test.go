package main

import (
	"archive/zip"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestDataPackageExportAndImport(t *testing.T) {
	// 1. Source workspace with data, image, and sensitive ai-config.json
	srcDir := t.TempDir()
	mygo.App.SetPath(mygo.PathUserData, srcDir)

	// Write a dummy ai-config.json to verify it is NEVER exported.
	if err := os.WriteFile(filepath.Join(srcDir, "ai-config.json"), []byte(`{"apiKey":"sk-secret"}`), 0o600); err != nil {
		t.Fatalf("write ai-config: %v", err)
	}

	svcA := NewFlowService()
	proj, err := svcA.AddProject("项目A", "#3b82f6")
	if err != nil {
		t.Fatalf("AddProject: %v", err)
	}
	if _, err := svcA.AddTask("2026-12-27", "源任务1", true, TaskStatusFocus, "", proj.ID, ""); err != nil {
		t.Fatalf("AddTask: %v", err)
	}
	pngBytes := []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01}
	imgURL, err := svcA.SaveImageBytes("diagram.png", pngBytes)
	if err != nil {
		t.Fatalf("SaveImageBytes: %v", err)
	}
	imgName := strings.TrimPrefix(imgURL, "fbimg://")
	if _, err := svcA.SaveBlock("", "2026-12-27", "![架构图]("+imgURL+")", proj.ID, "", ""); err != nil {
		t.Fatalf("SaveBlock: %v", err)
	}
	if _, err := svcA.SaveNote("week:2026-12-21", "源周总结"); err != nil {
		t.Fatalf("SaveNote: %v", err)
	}

	zipPath := filepath.Join(t.TempDir(), "flowbook-backup.zip")
	expRes, err := svcA.ExportDataPackageTo(zipPath)
	if err != nil {
		t.Fatalf("ExportDataPackageTo: %v", err)
	}
	if expRes.Projects != 1 || expRes.Tasks != 1 || expRes.Blocks != 1 || expRes.Notes != 1 || expRes.Images != 1 {
		t.Fatalf("unexpected export result: %+v", expRes)
	}

	// Verify zip contents do NOT contain ai-config.json and DO contain manifest, data, image.
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		t.Fatalf("open exported zip: %v", err)
	}
	entries := map[string]bool{}
	for _, f := range zr.File {
		entries[f.Name] = true
		if strings.Contains(f.Name, "ai-config") {
			t.Fatalf("sensitive ai-config leaked into export zip: %s", f.Name)
		}
	}
	_ = zr.Close()
	if !entries["manifest.json"] || !entries["flowbook-data.json"] || !entries["images/"+imgName] {
		t.Fatalf("missing expected entries in zip: %+v", entries)
	}

	// 2. Destination workspace with its own existing data -> test MERGE mode.
	dstDir := t.TempDir()
	mygo.App.SetPath(mygo.PathUserData, dstDir)

	svcB := NewFlowService()
	if _, err := svcB.AddProject("本地原有项目", "#10b981"); err != nil {
		t.Fatalf("AddProject B: %v", err)
	}
	if _, err := svcB.AddTask("2026-12-27", "本地任务", true, TaskStatusTodo, "", "", ""); err != nil {
		t.Fatalf("AddTask B: %v", err)
	}

	mergeRes, err := svcB.ImportDataPackageFrom(zipPath, "merge")
	if err != nil {
		t.Fatalf("ImportDataPackageFrom merge: %v", err)
	}
	if mergeRes.Images != 1 || mergeRes.BackupPath == "" {
		t.Fatalf("unexpected merge result: %+v", mergeRes)
	}
	if _, err := os.Stat(mergeRes.BackupPath); err != nil {
		t.Fatalf("expected safety backup at %s: %v", mergeRes.BackupPath, err)
	}
	if _, err := os.Stat(filepath.Join(dstDir, "images", imgName)); err != nil {
		t.Fatalf("expected imported image in dstDir: %v", err)
	}

	snapMerged, err := svcB.GetSnapshot()
	if err != nil {
		t.Fatalf("GetSnapshot merged: %v", err)
	}
	if len(snapMerged.Projects) != 2 || len(snapMerged.Tasks) != 2 || len(snapMerged.Blocks) != 1 || len(snapMerged.Notes) != 1 {
		t.Fatalf("merge mismatch: projects=%d tasks=%d blocks=%d notes=%d",
			len(snapMerged.Projects), len(snapMerged.Tasks), len(snapMerged.Blocks), len(snapMerged.Notes))
	}

	// 3. Test REPLACE mode -> overwrites local-only items with backup snapshot.
	replaceRes, err := svcB.ImportDataPackageFrom(zipPath, "replace")
	if err != nil {
		t.Fatalf("ImportDataPackageFrom replace: %v", err)
	}
	if replaceRes.Mode != "replace" {
		t.Fatalf("unexpected replace result: %+v", replaceRes)
	}
	snapReplaced, err := svcB.GetSnapshot()
	if err != nil {
		t.Fatalf("GetSnapshot replaced: %v", err)
	}
	if len(snapReplaced.Projects) != 1 || len(snapReplaced.Tasks) != 1 || snapReplaced.Projects[0].Name != "项目A" {
		t.Fatalf("replace mismatch: projects=%+v tasks=%d", snapReplaced.Projects, len(snapReplaced.Tasks))
	}

	// 4. Test raw JSON import (e.g. restoring from safety backup file).
	if _, err := svcB.ImportDataPackageFrom(mergeRes.BackupPath, "replace"); err != nil {
		t.Fatalf("ImportDataPackageFrom raw json backup: %v", err)
	}
	snapRestored, _ := svcB.GetSnapshot()
	if len(snapRestored.Projects) != 1 || snapRestored.Projects[0].Name != "本地原有项目" {
		t.Fatalf("restore from safety backup mismatch: %+v", snapRestored.Projects)
	}

	// 5. Reject invalid JSON file.
	badJSON := filepath.Join(t.TempDir(), "not-flowbook.json")
	_ = os.WriteFile(badJSON, []byte(`{"foo":"bar"}`), 0o600)
	if _, err := svcB.ImportDataPackageFrom(badJSON, "merge"); err == nil {
		t.Fatalf("expected error for unrelated JSON file")
	}

	// 6. Reject Zip Slip path traversal.
	evilZip := filepath.Join(t.TempDir(), "evil.zip")
	ef, _ := os.Create(evilZip)
	ezw := zip.NewWriter(ef)
	ew, _ := ezw.Create("../../evil.txt")
	_, _ = ew.Write([]byte("pwn"))
	_ = ezw.Close()
	_ = ef.Close()
	if _, err := svcB.ImportDataPackageFrom(evilZip, "merge"); err == nil {
		t.Fatalf("expected error for zip slip traversal")
	}
}
