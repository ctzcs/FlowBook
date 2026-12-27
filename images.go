package main

import (
	"context"
	"errors"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
)

const maxImageBytes = 20 << 20 // 20 MB

var allowedImageExts = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".bmp":  "image/bmp",
	".svg":  "image/svg+xml",
}

func imagesDir() (string, error) {
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return "", err
	}
	out := filepath.Join(dir, "images")
	if err := os.MkdirAll(out, 0o755); err != nil {
		return "", err
	}
	return out, nil
}

// registerImageProtocol serves local Markdown images stored under <PathUserData>/images via fbimg://.
func registerImageProtocol() {
	mygo.Protocol.HandleFunc("fbimg", func(w http.ResponseWriter, r *http.Request) {
		name := filepath.Base(strings.TrimPrefix(r.URL.Path, "/"))
		if name == "" || name == "." || name == "/" || strings.Contains(name, "..") {
			http.NotFound(w, r)
			return
		}
		ext := strings.ToLower(filepath.Ext(name))
		ct, ok := allowedImageExts[ext]
		if !ok {
			http.NotFound(w, r)
			return
		}
		dir, err := imagesDir()
		if err != nil {
			http.Error(w, "images directory unavailable", http.StatusInternalServerError)
			return
		}
		fullPath := filepath.Join(dir, name)
		data, err := os.ReadFile(fullPath)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", ct)
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		_, _ = w.Write(data)
	})
}

func detectImageExt(filename string, data []byte) string {
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(filename)))
	if _, ok := allowedImageExts[ext]; ok {
		return ext
	}
	ct := http.DetectContentType(data)
	if exts, err := mime.ExtensionsByType(ct); err == nil {
		for _, e := range exts {
			e = strings.ToLower(e)
			if _, ok := allowedImageExts[e]; ok {
				return e
			}
		}
	}
	switch {
	case strings.Contains(ct, "png"):
		return ".png"
	case strings.Contains(ct, "jpeg"):
		return ".jpg"
	case strings.Contains(ct, "gif"):
		return ".gif"
	case strings.Contains(ct, "webp"):
		return ".webp"
	default:
		return ".png"
	}
}

// SaveImageBytes stores raw image bytes (base64 on TS side) under <PathUserData>/images
// and returns a portable Markdown URL "fbimg://<filename>".
func (s *FlowService) SaveImageBytes(filename string, data []byte) (string, error) {
	if len(data) == 0 {
		return "", errors.New("图片数据为空")
	}
	if len(data) > maxImageBytes {
		return "", errors.New("图片超过 20MB 限制")
	}
	dir, err := imagesDir()
	if err != nil {
		return "", err
	}
	ext := detectImageExt(filename, data)
	savedName := newID("img") + ext
	if err := os.WriteFile(filepath.Join(dir, savedName), data, 0o600); err != nil {
		return "", err
	}
	return "fbimg://" + savedName, nil
}

// ImportImageFile copies a local image file into <PathUserData>/images and returns "fbimg://<filename>".
func (s *FlowService) ImportImageFile(localPath string) (string, error) {
	localPath = strings.TrimSpace(localPath)
	if localPath == "" {
		return "", errors.New("图片路径为空")
	}
	ext := strings.ToLower(filepath.Ext(localPath))
	if _, ok := allowedImageExts[ext]; !ok {
		return "", errors.New("不支持的图片格式（支持 png/jpg/gif/webp/bmp/svg）")
	}
	info, err := os.Stat(localPath)
	if err != nil {
		return "", err
	}
	if info.Size() > maxImageBytes {
		return "", errors.New("图片超过 20MB 限制")
	}
	data, err := os.ReadFile(localPath)
	if err != nil {
		return "", err
	}
	return s.SaveImageBytes(filepath.Base(localPath), data)
}

// PickImage opens a native image picker dialog and imports the chosen image.
// Returns "" if the user canceled.
func (s *FlowService) PickImage(ctx context.Context) (string, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: mygo.CallerWindow(ctx),
		Title:  "选择图片插入笔记",
		Filters: []mygo.FileFilter{
			{
				Name:       "图片文件",
				Extensions: []string{"png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"},
			},
		},
	})
	if err != nil || len(paths) == 0 {
		return "", err
	}
	return s.ImportImageFile(paths[0])
}
