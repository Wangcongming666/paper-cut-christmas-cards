# 3D 纸雕圣诞贺卡 · Paper Cut Christmas Cards

基于 Three.js 的交互式立体纸雕贺卡。支持五款圣诞主题、翻页展开、拖拽旋转、祝福文字编辑、纸张浮雕与烫金效果、环境粒子及八音盒音乐。


## 不会部署？下载后双击就能看

**[点击下载单文件 HTML 版](https://github.com/Wangcongming666/paper-cut-christmas-cards/raw/refs/heads/main/3D%E7%AB%8B%E4%BD%93%E7%BA%B8%E9%9B%95%E8%B4%BA%E5%8D%A1-%E7%9B%B4%E6%8E%A5%E6%89%93%E5%BC%80%E5%88%86%E4%BA%AB.html)**

1. 下载 `3D立体纸雕贺卡-直接打开分享.html`，保存到电脑。
2. 双击文件，用 Chrome、Edge 或 Safari 打开，无需安装 Node.js 或配置服务器。
3. 如果出现代码页面，请点击 GitHub 文件页右上角的 **Download raw file（下载原始文件）**，保存后再打开。

五款贺卡与美术资源均已内置，可以离线翻页、旋转并编辑祝福。


## 本地运行

无需安装 npm 依赖；Three.js 和字体已保存在 `vendor/` 中。请使用静态 HTTP 服务访问：

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

打开 <http://127.0.0.1:8000/>。

## 目录

- `index.html`、`app.js`：页面入口和交互控制。
- `scene.js`、`surfaces.js`：3D 场景、纸张与材质。
- `bend.js`、`motion.js`、`live.js`：纸张弯曲、弹簧动画及元素互动。
- `cards.js`、`themes/`：主题配置与美术资源。
- `ambientBg.js`、`particles.js`、`musicBox.js`：背景、粒子与音乐。
- `vendor/`：本地 Three.js、字体和依赖许可证。
- `build_standalone.py`：单文件分享版生成脚本；当前脚本使用原开发目录及相邻圣诞树项目中的 esbuild，迁移后需调整脚本路径。单文件 HTML 分享版已纳入仓库，便于下载后直接打开。

## 部署

将源码目录交给 Nginx 等静态服务器托管即可，保留相对目录结构。无须应用后端。

## 来源与许可

本项目基于 [dongliang1993/3d-card-master](https://github.com/dongliang1993/3d-card-master) 修改，保留仓库中的原始许可证和署名。

Required Notice: christmas-cards © 2026 dongliang

使用与再分发须遵守 [LICENSE](./LICENSE) 中的 PolyForm Noncommercial License 1.0.0。第三方依赖和字体另遵守各自许可证。
