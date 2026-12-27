package main

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

const (
	backupFormatName      = "flowbook-backup"
	backupFormatVersion   = 1
	maxBackupJSONBytes    = 32 << 20  // 32 MB
	maxBackupTotalBytes   = 256 << 20 // 256 MB
	maxBackupImageEntries = 5000
)

// DataPackageResult describes the outcome of exporting or importing a FlowBook data package.
type DataPackageResult struct {
	Canceled   bool   `json:"canceled"`
	Path       string `json:"path"`
	Mode       string `json:"mode"` // "export" | "merge" | "replace"
	Projects   int    `json:"projects"`
	Tasks      int    `json:"tasks"`
	Blocks     int    `json:"blocks"`
	Parking    int    `json:"parking"`
	Mistakes   int    `json:"mistakes"`
	Notes      int    `json:"notes"`
	Principles int    `json:"principles"`
	Images     int    `json:"images"`
	BackupPath string `json:"backupPath,omitempty"`
}

type backupManifest struct {
	Format        string `json:"format"`
	Version       int    `json:"version"`
	AppVersion    string `json:"appVersion"`
	SchemaVersion int    `json:"schemaVersion"`
	ExportedAt    string `json:"exportedAt"`
	ImageCount    int    `json:"imageCount"`
}

func currentBackupAppVersion() string {
	if v := strings.TrimSpace(mygo.App.Version()); v != "" {
		return v
	}
	return AppVersion
}

func normalizePersistedData(d *persistedData) {
	if d.Projects == nil {
		d.Projects = []Project{}
	}
	if d.Tasks == nil {
		d.Tasks = []Task{}
	}
	if d.Blocks == nil {
		d.Blocks = []NoteBlock{}
	}
	if d.Parking == nil {
		d.Parking = []ParkingItem{}
	}
	if d.Mistakes == nil {
		d.Mistakes = []Mistake{}
	}
	if d.Rules == nil {
		d.Rules = []Rule{}
	}
	if d.Notes == nil {
		d.Notes = []NoteEntry{}
	}
	if d.Principles == nil {
		d.Principles = []PrincipleCard{}
	}
	if d.CustomTags == nil {
		d.CustomTags = []string{}
	}
	if d.SchemaVersion < 2 {
		d.SchemaVersion = 2
	}
}

func validateFlowBookJSON(raw []byte) (persistedData, error) {
	var rawObj map[string]json.RawMessage
	if err := json.Unmarshal(raw, &rawObj); err != nil {
		return persistedData{}, fmt.Errorf("JSON 解析失败：%w", err)
	}
	knownKeys := []string{
		"schemaVersion", "projects", "tasks", "blocks",
		"parking", "mistakes", "rules", "notes", "principles", "customTags",
	}
	hasKnown := false
	for _, k := range knownKeys {
		if _, ok := rawObj[k]; ok {
			hasKnown = true
			break
		}
	}
	if !hasKnown {
		return persistedData{}, errors.New("文件不是有效的 FlowBook 数据结构")
	}
	var parsed persistedData
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return persistedData{}, fmt.Errorf("数据结构解析失败：%w", err)
	}
	normalizePersistedData(&parsed)
	return parsed, nil
}

func readLimited(r io.Reader, limit int64) ([]byte, error) {
	lr := io.LimitReader(r, limit+1)
	b, err := io.ReadAll(lr)
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, fmt.Errorf("文件内容超过大小限制（%d MB）", limit>>20)
	}
	return b, nil
}

// ExportDataPackage opens a native Save dialog and exports all FlowBook data and local images into a .zip package.
// AI API keys/config are intentionally excluded for security.
func (s *FlowService) ExportDataPackage(ctx context.Context) (DataPackageResult, error) {
	defaultName := fmt.Sprintf("flowbook-backup-%s.zip", time.Now().Format("2006-01-02"))
	destPath, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "导出 FlowBook 数据包",
		DefaultPath: defaultName,
		Filters: []mygo.FileFilter{
			{Name: "FlowBook 数据包 (*.zip)", Extensions: []string{"zip"}},
		},
	})
	if err != nil || strings.TrimSpace(destPath) == "" {
		return DataPackageResult{Canceled: true, Mode: "export"}, err
	}
	if !strings.EqualFold(filepath.Ext(destPath), ".zip") {
		destPath += ".zip"
	}
	return s.ExportDataPackageTo(destPath)
}

// ExportDataPackageTo writes a complete FlowBook backup archive (manifest.json + flowbook-data.json + images/*) to destPath.
func (s *FlowService) ExportDataPackageTo(destPath string) (DataPackageResult, error) {
	destPath = strings.TrimSpace(destPath)
	if destPath == "" {
		return DataPackageResult{}, errors.New("导出路径为空")
	}

	s.mu.Lock()
	if err := s.ensureLoadedLocked(); err != nil {
		s.mu.Unlock()
		return DataPackageResult{}, err
	}
	snapshot := s.data
	snapshot.SchemaVersion = 2
	jsonBytes, err := json.MarshalIndent(snapshot, "", "  ")
	s.mu.Unlock()
	if err != nil {
		return DataPackageResult{}, err
	}

	// Collect allowed image files from <PathUserData>/images (best effort if dir doesn't exist yet).
	type imageFile struct {
		name string
		path string
		ext  string
	}
	var imgs []imageFile
	if imgDir, err := imagesDir(); err == nil {
		if entries, err := os.ReadDir(imgDir); err == nil {
			for _, ent := range entries {
				if ent.IsDir() || ent.Type()&os.ModeSymlink != 0 {
					continue
				}
				name := ent.Name()
				ext := strings.ToLower(filepath.Ext(name))
				if _, ok := allowedImageExts[ext]; !ok {
					continue
				}
				info, err := ent.Info()
				if err != nil || info.Size() <= 0 || info.Size() > maxImageBytes {
					continue
				}
				imgs = append(imgs, imageFile{
					name: name,
					path: filepath.Join(imgDir, name),
					ext:  ext,
				})
			}
		}
	}

	if err := os.MkdirAll(filepath.Dir(destPath), 0o755); err != nil {
		return DataPackageResult{}, err
	}
	tmpPath := destPath + ".tmp"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
	if err != nil {
		return DataPackageResult{}, err
	}
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	zw := zip.NewWriter(f)
	now := time.Now()

	writeEntry := func(entryName string, method uint16, payload []byte) error {
		hdr := &zip.FileHeader{
			Name:     entryName,
			Method:   method,
			Modified: now,
		}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		_, err = w.Write(payload)
		return err
	}

	manifestBytes, err := json.MarshalIndent(backupManifest{
		Format:        backupFormatName,
		Version:       backupFormatVersion,
		AppVersion:    currentBackupAppVersion(),
		SchemaVersion: 2,
		ExportedAt:    now.Format(time.RFC3339),
		ImageCount:    len(imgs),
	}, "", "  ")
	if err != nil {
		_ = zw.Close()
		_ = f.Close()
		return DataPackageResult{}, err
	}
	if err := writeEntry("manifest.json", zip.Deflate, manifestBytes); err != nil {
		_ = zw.Close()
		_ = f.Close()
		return DataPackageResult{}, err
	}
	if err := writeEntry("flowbook-data.json", zip.Deflate, jsonBytes); err != nil {
		_ = zw.Close()
		_ = f.Close()
		return DataPackageResult{}, err
	}

	exportedImages := 0
	for _, im := range imgs {
		data, err := os.ReadFile(im.path)
		if err != nil {
			continue
		}
		method := zip.Store
		if im.ext == ".svg" || im.ext == ".bmp" {
			method = zip.Deflate
		}
		if err := writeEntry("images/"+im.name, method, data); err != nil {
			_ = zw.Close()
			_ = f.Close()
			return DataPackageResult{}, err
		}
		exportedImages++
	}

	if err := zw.Close(); err != nil {
		_ = f.Close()
		return DataPackageResult{}, err
	}
	if err := f.Close(); err != nil {
		return DataPackageResult{}, err
	}

	// Replace destination file cleanly on Windows & POSIX.
	if err := os.Remove(destPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return DataPackageResult{}, err
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		return DataPackageResult{}, err
	}
	cleanupTmp = false

	return DataPackageResult{
		Path:       destPath,
		Mode:       "export",
		Projects:   len(snapshot.Projects),
		Tasks:      len(snapshot.Tasks),
		Blocks:     len(snapshot.Blocks),
		Parking:    len(snapshot.Parking),
		Mistakes:   len(snapshot.Mistakes),
		Notes:      len(snapshot.Notes),
		Principles: len(snapshot.Principles),
		Images:     exportedImages,
	}, nil
}

// ImportDataPackage opens a native Open dialog and imports a .zip FlowBook package (or raw flowbook-data.json).
// mode must be "merge" (keep existing items and merge new/newer ones) or "replace" (overwrite after auto-backup).
func (s *FlowService) ImportDataPackage(ctx context.Context, mode string) (DataPackageResult, error) {
	mode = strings.TrimSpace(strings.ToLower(mode))
	if mode == "" {
		mode = "merge"
	}
	if mode != "merge" && mode != "replace" {
		return DataPackageResult{}, fmt.Errorf("无效的导入模式：%s", mode)
	}

	title := "导入 FlowBook 数据包（合并模式）"
	if mode == "replace" {
		title = "导入 FlowBook 数据包（完全覆盖恢复）"
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: mygo.CallerWindow(ctx),
		Title:  title,
		Filters: []mygo.FileFilter{
			{Name: "FlowBook 数据包 (*.zip;*.json)", Extensions: []string{"zip", "json"}},
		},
	})
	if err != nil || len(paths) == 0 {
		return DataPackageResult{Canceled: true, Mode: mode}, err
	}
	return s.ImportDataPackageFrom(paths[0], mode)
}

// ImportDataPackageFrom validates and imports a FlowBook .zip archive or raw flowbook-data.json file.
// Always creates an automatic pre-import JSON backup under <PathUserData>/backups/ before mutating state.
func (s *FlowService) ImportDataPackageFrom(srcPath string, mode string) (DataPackageResult, error) {
	srcPath = strings.TrimSpace(srcPath)
	if srcPath == "" {
		return DataPackageResult{}, errors.New("导入文件路径为空")
	}
	mode = strings.TrimSpace(strings.ToLower(mode))
	if mode == "" {
		mode = "merge"
	}
	if mode != "merge" && mode != "replace" {
		return DataPackageResult{}, fmt.Errorf("无效的导入模式：%s", mode)
	}

	var (
		incoming      persistedData
		incomingImgs  = map[string][]byte{}
		ext           = strings.ToLower(filepath.Ext(srcPath))
		totalReadSize int64
	)

	if ext == ".json" {
		f, err := os.Open(srcPath)
		if err != nil {
			return DataPackageResult{}, err
		}
		raw, err := readLimited(f, maxBackupJSONBytes)
		_ = f.Close()
		if err != nil {
			return DataPackageResult{}, err
		}
		parsed, err := validateFlowBookJSON(raw)
		if err != nil {
			return DataPackageResult{}, err
		}
		incoming = parsed
	} else {
		zr, err := zip.OpenReader(srcPath)
		if err != nil {
			return DataPackageResult{}, fmt.Errorf("无法打开数据包（请确认是有效的 .zip 文件）：%w", err)
		}
		defer zr.Close()

		var dataJSONBytes []byte
		var manifest *backupManifest

		for _, zf := range zr.File {
			if zf.FileInfo().IsDir() {
				continue
			}
			cleanName := path.Clean(strings.ReplaceAll(zf.Name, "\\", "/"))
			if strings.HasPrefix(cleanName, "/") || strings.HasPrefix(cleanName, "../") || strings.Contains(cleanName, "/../") {
				return DataPackageResult{}, fmt.Errorf("数据包包含非法路径：%s", zf.Name)
			}
			if strings.HasPrefix(cleanName, "__MACOSX/") {
				continue
			}

			switch {
			case cleanName == "manifest.json":
				rc, err := zf.Open()
				if err != nil {
					return DataPackageResult{}, err
				}
				b, err := readLimited(rc, 1<<20)
				_ = rc.Close()
				if err != nil {
					return DataPackageResult{}, err
				}
				var m backupManifest
				if err := json.Unmarshal(b, &m); err != nil {
					return DataPackageResult{}, fmt.Errorf("manifest.json 解析失败：%w", err)
				}
				if m.Format != "" && m.Format != backupFormatName {
					return DataPackageResult{}, fmt.Errorf("不支持的数据包格式：%s", m.Format)
				}
				manifest = &m

			case cleanName == "flowbook-data.json":
				rc, err := zf.Open()
				if err != nil {
					return DataPackageResult{}, err
				}
				b, err := readLimited(rc, maxBackupJSONBytes)
				_ = rc.Close()
				if err != nil {
					return DataPackageResult{}, err
				}
				totalReadSize += int64(len(b))
				if totalReadSize > maxBackupTotalBytes {
					return DataPackageResult{}, errors.New("数据包解压总大小超过 256MB 限制")
				}
				dataJSONBytes = b

			case strings.HasPrefix(cleanName, "images/"):
				rel := strings.TrimPrefix(cleanName, "images/")
				if rel == "" || strings.Contains(rel, "/") || rel == "." || rel == ".." {
					continue
				}
				imgExt := strings.ToLower(filepath.Ext(rel))
				if _, ok := allowedImageExts[imgExt]; !ok {
					continue
				}
				if len(incomingImgs) >= maxBackupImageEntries {
					return DataPackageResult{}, errors.New("数据包图片数量超过上限")
				}
				rc, err := zf.Open()
				if err != nil {
					return DataPackageResult{}, err
				}
				b, err := readLimited(rc, maxImageBytes)
				_ = rc.Close()
				if err != nil {
					return DataPackageResult{}, fmt.Errorf("读取图片 %s 失败：%w", rel, err)
				}
				totalReadSize += int64(len(b))
				if totalReadSize > maxBackupTotalBytes {
					return DataPackageResult{}, errors.New("数据包解压总大小超过 256MB 限制")
				}
				incomingImgs[rel] = b
			}
		}

		_ = manifest
		if len(dataJSONBytes) == 0 {
			return DataPackageResult{}, errors.New("数据包中缺少 flowbook-data.json")
		}
		parsed, err := validateFlowBookJSON(dataJSONBytes)
		if err != nil {
			return DataPackageResult{}, err
		}
		incoming = parsed
	}

	// Write images first (before mutating JSON state) so referenced fbimg:// URLs exist immediately.
	importedImages := 0
	if len(incomingImgs) > 0 {
		imgDir, err := imagesDir()
		if err != nil {
			return DataPackageResult{}, err
		}
		for name, payload := range incomingImgs {
			target := filepath.Join(imgDir, filepath.Base(name))
			if mode == "merge" {
				if _, err := os.Stat(target); err == nil {
					continue
				}
			}
			if err := os.WriteFile(target, payload, 0o600); err != nil {
				return DataPackageResult{}, fmt.Errorf("写入图片 %s 失败：%w", name, err)
			}
			importedImages++
		}
	}

	s.mu.Lock()
	if err := s.ensureLoadedLocked(); err != nil {
		s.mu.Unlock()
		return DataPackageResult{}, err
	}

	// Automatic safety backup before mutating live data.
	backupPath := ""
	if userDir, err := mygo.App.Path(mygo.PathUserData); err == nil {
		backupDir := filepath.Join(userDir, "backups")
		if err := os.MkdirAll(backupDir, 0o755); err == nil {
			backupPath = filepath.Join(backupDir, fmt.Sprintf("before-import-%s-%s.json", time.Now().Format("20060102-150405"), newID("bak")))
			if rawCur, err := json.MarshalIndent(s.data, "", "  "); err == nil {
				_ = os.WriteFile(backupPath, rawCur, 0o600)
			} else {
				backupPath = ""
			}
		}
	}

	if mode == "replace" {
		s.data = incoming
	} else {
		s.data = mergePersistedData(s.data, incoming)
	}
	if err := s.saveLocked(); err != nil {
		s.mu.Unlock()
		return DataPackageResult{}, err
	}
	notifyFn := s.onPrinciplesChanged
	s.mu.Unlock()

	if notifyFn != nil {
		notifyFn("", false)
	}

	return DataPackageResult{
		Path:       srcPath,
		Mode:       mode,
		Projects:   len(incoming.Projects),
		Tasks:      len(incoming.Tasks),
		Blocks:     len(incoming.Blocks),
		Parking:    len(incoming.Parking),
		Mistakes:   len(incoming.Mistakes),
		Notes:      len(incoming.Notes),
		Principles: len(incoming.Principles),
		Images:     importedImages,
		BackupPath: backupPath,
	}, nil
}

func mergePersistedData(base, incoming persistedData) persistedData {
	normalizePersistedData(&base)
	normalizePersistedData(&incoming)

	// Projects by ID
	projIdx := map[string]int{}
	for i, p := range base.Projects {
		projIdx[p.ID] = i
	}
	for _, p := range incoming.Projects {
		if p.ID == "" {
			continue
		}
		if _, exists := projIdx[p.ID]; !exists {
			projIdx[p.ID] = len(base.Projects)
			base.Projects = append(base.Projects, p)
		}
	}

	// Tasks by ID (prefer newer UpdatedAt if both exist)
	taskIdx := map[string]int{}
	for i, t := range base.Tasks {
		taskIdx[t.ID] = i
	}
	for _, t := range incoming.Tasks {
		if t.ID == "" {
			continue
		}
		if idx, exists := taskIdx[t.ID]; exists {
			if t.UpdatedAt > base.Tasks[idx].UpdatedAt {
				base.Tasks[idx] = t
			}
		} else {
			taskIdx[t.ID] = len(base.Tasks)
			base.Tasks = append(base.Tasks, t)
		}
	}

	// Blocks by ID (prefer newer UpdatedAt)
	blkIdx := map[string]int{}
	for i, b := range base.Blocks {
		blkIdx[b.ID] = i
	}
	for _, b := range incoming.Blocks {
		if b.ID == "" {
			continue
		}
		if idx, exists := blkIdx[b.ID]; exists {
			if b.UpdatedAt > base.Blocks[idx].UpdatedAt {
				base.Blocks[idx] = b
			}
		} else {
			blkIdx[b.ID] = len(base.Blocks)
			base.Blocks = append(base.Blocks, b)
		}
	}

	// Parking by ID
	parkIdx := map[string]int{}
	for i, p := range base.Parking {
		parkIdx[p.ID] = i
	}
	for _, p := range incoming.Parking {
		if p.ID == "" {
			continue
		}
		if _, exists := parkIdx[p.ID]; !exists {
			parkIdx[p.ID] = len(base.Parking)
			base.Parking = append(base.Parking, p)
		}
	}

	// Mistakes / reflections by ID
	misIdx := map[string]int{}
	for i, m := range base.Mistakes {
		misIdx[m.ID] = i
	}
	for _, m := range incoming.Mistakes {
		if m.ID == "" {
			continue
		}
		if _, exists := misIdx[m.ID]; !exists {
			misIdx[m.ID] = len(base.Mistakes)
			base.Mistakes = append(base.Mistakes, m)
		}
	}

	// Rules by ID
	ruleIdx := map[string]int{}
	for i, r := range base.Rules {
		ruleIdx[r.ID] = i
	}
	for _, r := range incoming.Rules {
		if r.ID == "" {
			continue
		}
		if _, exists := ruleIdx[r.ID]; !exists {
			ruleIdx[r.ID] = len(base.Rules)
			base.Rules = append(base.Rules, r)
		}
	}

	// Notes by Key (prefer newer UpdatedAt or non-empty over empty)
	noteIdx := map[string]int{}
	for i, n := range base.Notes {
		noteIdx[n.Key] = i
	}
	for _, n := range incoming.Notes {
		if n.Key == "" {
			continue
		}
		if idx, exists := noteIdx[n.Key]; exists {
			if n.UpdatedAt > base.Notes[idx].UpdatedAt || (strings.TrimSpace(base.Notes[idx].Content) == "" && strings.TrimSpace(n.Content) != "") {
				base.Notes[idx] = n
			}
		} else {
			noteIdx[n.Key] = len(base.Notes)
			base.Notes = append(base.Notes, n)
		}
	}

	// Principles by ID (prefer newer UpdatedAt)
	prinIdx := map[string]int{}
	for i, c := range base.Principles {
		prinIdx[c.ID] = i
	}
	for _, c := range incoming.Principles {
		if c.ID == "" {
			continue
		}
		if idx, exists := prinIdx[c.ID]; exists {
			if c.UpdatedAt > base.Principles[idx].UpdatedAt {
				base.Principles[idx] = c
			}
		} else {
			prinIdx[c.ID] = len(base.Principles)
			base.Principles = append(base.Principles, c)
		}
	}

	// CustomTags union
	tagSet := map[string]bool{}
	for _, t := range base.CustomTags {
		tagSet[t] = true
	}
	for _, t := range incoming.CustomTags {
		t = strings.TrimSpace(t)
		if t != "" && !tagSet[t] {
			tagSet[t] = true
			base.CustomTags = append(base.CustomTags, t)
		}
	}

	base.SchemaVersion = 2
	return base
}
