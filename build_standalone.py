#!/usr/bin/env python3
"""Bundle the entire 5-card 3D Stereoscopic Greeting Card Gallery into ONE
self-contained, double-clickable HTML file (works on file://, WeChat, AirDrop,
Netlify Drop, Cloudflare Pages — zero server, zero CDN, zero install)."""

import base64
import json
import re
import subprocess
from pathlib import Path

ROOT = Path('/Users/wangcong/Desktop/dianzi/3d-greeting-card')
ESBUILD = Path('/Users/wangcong/Desktop/dianzi/christmas-tree-3d/node_modules/.bin/esbuild')
OUT_HTML = ROOT / '3D立体纸雕贺卡-直接打开分享.html'
THEMES = ['frost-village', 'winter-moonlight', 'pine-robin', 'crimson-shop', 'lilac-twilight']


def b64_data_uri(path: Path, mime: str) -> str:
    raw = path.read_bytes()
    return f'data:{mime};base64,' + base64.b64encode(raw).decode('ascii')


def main():
    # 1. Bundle all ES modules + Three.js into one classic IIFE JS bundle via local esbuild
    res = subprocess.run(
        [
            str(ESBUILD),
            str(ROOT / 'app.js'),
            '--bundle',
            '--format=iife',
            '--minify',
            '--target=es2020',
            '--log-level=warning',
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    js_bundle = res.stdout.replace('</script', '<\\/script')

    # 2. Collect all required JSON manifests & WebP images for all 5 themes
    embedded_json = {}
    embedded_assets = {}
    asset_count = 0

    for tname in THEMES:
        tdir = ROOT / 'themes' / tname
        layout_rel = f'themes/{tname}/art/layout.json'
        layout = json.loads((tdir / 'art' / 'layout.json').read_text(encoding='utf-8'))
        embedded_json[layout_rel] = layout

        manifest_rel = f'themes/{tname}/art/baked/manifest.json'
        manifest = json.loads((tdir / 'art' / 'baked' / 'manifest.json').read_text(encoding='utf-8'))
        # Keep only entries actually loaded by scene.js ('base' and 'layer-*')
        used_entries = [
            e for e in manifest.get('entries', [])
            if e.get('name') == 'base' or str(e.get('name', '')).startswith('layer-')
        ]
        embedded_json[manifest_rel] = {**manifest, 'entries': used_entries}

        def add_img(rel_inside_theme: str):
            nonlocal asset_count
            clean = rel_inside_theme.lstrip('./')
            key = f'themes/{tname}/{clean}'
            if key in embedded_assets:
                return
            fp = tdir / clean
            if fp.is_file():
                embedded_assets[key] = b64_data_uri(fp, 'image/webp')
                asset_count += 1

        add_img(layout['base'])
        add_img(layout['cover'])
        for it in layout.get('items', []):
            add_img(it['src'])
        for m in layout.get('motifs', []):
            if 'src' in m:
                add_img(m['src'])
        for e in used_entries:
            if 'normal' in e:
                add_img(f"art/baked/{e['normal']}")
            if 'surface' in e:
                add_img(f"art/baked/{e['surface']}")

    # 3. Inline Caveat English handwriting woff2 font (tiny ~35KB) + paper.css
    fonts_css = (ROOT / 'vendor' / 'fonts' / 'fonts.css').read_text(encoding='utf-8')
    caveat_blocks = []
    for block in re.findall(r'@font-face\s*\{[^}]+\}', fonts_css):
        if 'Caveat' in block:
            def repl_font(m):
                fname = m.group(1)
                fp = ROOT / 'vendor' / 'fonts' / fname
                if fp.is_file():
                    return f"url('{b64_data_uri(fp, 'font/woff2')}')"
                return m.group(0)
            caveat_blocks.append(re.sub(r"url\(['\"]?\.\/([^'\")]+)['\"]?\)", repl_font, block))

    paper_css = (ROOT / 'paper.css').read_text(encoding='utf-8')
    inline_css = '\n'.join(caveat_blocks) + '\n' + paper_css

    # 4. Read index.html and replace external CSS/JS/CSP with clean self-contained inline versions
    html = (ROOT / 'index.html').read_text(encoding='utf-8')

    # Relax CSP for standalone file:// & data: URIs while staying 100% offline-safe
    html = re.sub(
        r'<meta http-equiv="Content-Security-Policy"[^>]*>',
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; connect-src data: blob:;">',
        html,
    )

    # Inline CSS
    html = html.replace('<link rel="stylesheet" href="./vendor/fonts/fonts.css">', '')
    html = re.sub(
        r'<link rel="stylesheet" href="./paper\.css(?:\?v=\d+)?">',
        f'<style>\n{inline_css}\n</style>\n  <script id="card-state-data" type="application/json">{{}}</script>',
        html,
    )

    # Replace proof img src with embedded data URI for default card (pine-robin)
    default_cover = embedded_assets['themes/pine-robin/art/cover.webp']
    html = html.replace('src="./themes/pine-robin/art/cover.webp"', f'src="{default_cover}"')

    # Remove the local-server warning notice text (not needed for standalone file!)
    html = html.replace(
        '本地预览：在本目录运行 python3 -m http.server 8000 --bind 127.0.0.1，再打开 http://127.0.0.1:8000/。',
        '',
    )

    # Inject embedded JSON + WebP assets + classic IIFE bundle right before </body>
    assets_js = (
        'window.__EMBEDDED_JSON__='
        + json.dumps(embedded_json, separators=(',', ':'), ensure_ascii=False).replace('</', '<\\/')
        + ';\nwindow.__EMBEDDED_ASSETS__='
        + json.dumps(embedded_assets, separators=(',', ':'), ensure_ascii=False).replace('</', '<\\/')
        + ';'
    )

    script_block = f'<script>\n{assets_js}\n</script>\n<script>\n{js_bundle}\n</script>'
    html = html.replace('<script type="module" src="./app.js"></script>', script_block)

    OUT_HTML.write_text(html, encoding='utf-8')
    mb = OUT_HTML.stat().st_size / (1024 * 1024)
    print(f'Built standalone HTML: {OUT_HTML} ({mb:.2f} MB, {asset_count} embedded WebP assets, 5 full 3D themes)')


if __name__ == '__main__':
    main()
