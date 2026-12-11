# 3D 纸雕圣诞贺卡 · Paper Cut Christmas Cards

基于 Three.js 的交互式立体纸雕贺卡。支持五款圣诞主题、翻页展开、拖拽旋转、祝福文字编辑、纸张浮雕与烫金效果、环境粒子及八音盒音乐。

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
- `build_standalone.py`：单文件分享版生成脚本；当前脚本使用原开发目录及相邻圣诞树项目中的 esbuild，迁移后需调整脚本路径。生成文件不纳入版本管理。

## 部署

将源码目录交给 Nginx 等静态服务器托管即可，保留相对目录结构。无须应用后端。

## 来源与许可

本项目基于 [dongliang1993/3d-card-master](https://github.com/dongliang1993/3d-card-master) 修改，保留仓库中的原始许可证和署名。

Required Notice: christmas-cards © 2026 dongliang

使用与再分发须遵守 [LICENSE](./LICENSE) 中的 PolyForm Noncommercial License 1.0.0。第三方依赖和字体另遵守各自许可证。
