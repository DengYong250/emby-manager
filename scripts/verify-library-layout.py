"""Browser coverage for the shared Emby-only library (after sh scripts/build.sh)."""
import asyncio
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from playwright.async_api import async_playwright, expect

ROOT = Path(__file__).resolve().parents[1] / 'apps/web/dist'
PANEL = 'http://panel.test'
FOLDERS = [dict(id='film', name='电影媒体库', type='movies'), dict(id='tv', name='剧集媒体库', type='tvshows')]
PAGE_SIZE = 24
NAMES = ['流浪地球', '漫长的季节', '回到未来', '时间的礼物', '海边电影院', '云中少女', '剧集续篇', '最后一场电影'] + [f'片库样例 {i}' for i in range(1, 46)]
ITEMS = [
    dict(id=f'media-{i}', name=name, year=2019, premiereDate='2019-02-05' if i == 0 else None,
         type='Series' if i in (1, 3, 6) else 'Movie', rating=8.4, runtimeMin=120,
         poster='/api/img/broken?h=320' if i == 1 else None if i == 2 else '/api/img/valid?h=320')
    for i, name in enumerate(NAMES)
]


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True)
        page = await browser.new_page(viewport={'width': 1440, 'height': 900}, reduced_motion='no-preference')
        requests, errors, external = [], [], []
        fail_next = False
        first_page = None
        page.on('pageerror', lambda error: errors.append(str(error)))
        await page.add_init_script('''(() => {
          const decode = HTMLImageElement.prototype.decode;
          const gate = new Promise(resolve => { window.releaseLibraryPosters = resolve; });
          HTMLImageElement.prototype.decode = function () {
            const result = decode.call(this);
            return this.closest('.library-art') ? result.then(() => gate) : result;
          };
        })()''')

        async def route(r):
            nonlocal fail_next
            url = urlsplit(r.request.url)
            if url.netloc != 'panel.test':
                external.append(url.netloc)
                await r.abort()
            elif url.path in ('/api/library', '/api/admin/library'):
                query = {name: values[0] for name, values in parse_qs(url.query).items()}
                requests.append((url.path, query))
                if fail_next:
                    fail_next = False
                    await r.fulfill(status=502, json={'error': '无法连接 Emby 服务器'})
                    return
                rows = list(ITEMS)
                for param in (query.get('kind'), query.get('library')):
                    if param:
                        rows = [i for i in rows if i['type'] == ('Movie' if param in ('movie', 'film') else 'Series')]
                if 'q' in query:
                    rows = [i for i in rows if query['q'] in i['name']]
                if 'tmdb' in query:
                    assert 'q' not in query
                    rows = [i for i in rows if query['tmdb'] == '535167' and i['id'] == 'media-0']
                start = int(query.get('start', '0'))
                next_start = min(start + PAGE_SIZE, len(rows))
                page_items = rows[start:next_start]
                if not query.get('library') and not query.get('kind') and not query.get('q') and start == PAGE_SIZE:
                    page_items = [ITEMS[0], dict(ITEMS[2], id='media-2-with-poster', poster=ITEMS[0]['poster']), *page_items]
                if first_page is not None:
                    await first_page.wait()
                await r.fulfill(json=dict(items=page_items, libraries=FOLDERS, total=len(rows), hasMore=next_start < len(rows),
                                          nextStart=next_start, posterSource='emby', tmdbConfigured=False))
            elif url.path == '/api/img/valid':
                await r.fulfill(path=str(ROOT / 'emby-console-favicon.png'))
            elif url.path == '/api/img/broken':
                await r.fulfill(status=404, body='not a poster')
            elif url.path == '/api/setup/status':
                await r.fulfill(json={'needsSetup': False})
            elif url.path.startswith('/api/'):
                await r.fulfill(json={'loggedIn': True, 'role': 'member', 'name': '小明', 'username': 'demo', 'emby': True, 'ok': True})
            else:
                asset = ROOT / url.path.lstrip('/')
                await r.fulfill(path=str(asset if asset.is_file() else ROOT / 'index.html'))

        await page.route('**/*', route)
        cards = page.locator('article.library-card')
        poster = cards.first.locator('.library-art img')
        loading_art = page.locator('.library-loading .library-art').first
        name = cards.locator('.library-title')
        grid_end = page.locator('.library-end')
        load_button = page.get_by_role('button', name='加载更多', exact=True)
        folder = page.get_by_role('button', name=re.compile('^选择媒体库：'))
        folders = page.get_by_role('listbox', name='选择媒体库')
        mode = page.get_by_role('button', name=re.compile('^搜索方式：'))
        for route_name, path, endpoint in (
            ('member', '/library', '/api/library'),
            ('admin', '/admin/media', '/api/admin/library'),
        ):
            await page.set_viewport_size({'width': 1440, 'height': 900})
            before = len(requests)
            first_page = asyncio.Event()
            await page.goto(PANEL + path, wait_until='domcontentloaded')
            try:
                await expect(loading_art).to_be_visible()
                await expect(page.locator('.content-inner')).to_have_css('animation-name', 'none')
                assert await loading_art.evaluate("e => getComputedStyle(e, '::after').animationName === 'none'")
                assert await page.locator('.library-loading').evaluate('e => e.getAnimations({subtree: true}).length === 0')
                art_height = await loading_art.evaluate('e => e.getBoundingClientRect().height')
            finally:
                first_page.set()
            await expect(cards).to_have_count(PAGE_SIZE)
            assert requests[-1][0] == endpoint
            # Only a count sits beside the type segments; the old summary line is gone.
            count = page.locator('.library-count')
            await expect(count).to_have_text(f'{len(NAMES)} 部')
            await expect(page.get_by_text('TMDB 海报', exact=True)).to_have_count(0)
            await expect(page.get_by_text('已显示', exact=False)).to_have_count(0)
            assert await count.evaluate('''e => {
                const group = document.querySelector('.library-kinds').getBoundingClientRect();
                const box = e.getBoundingClientRect();
                return box.width > 0 && box.left >= group.right - 1 && box.top >= group.top - 1 && box.bottom <= group.bottom + 1;
            }'''), path
            await page.wait_for_function("""() => {
                const img = document.querySelector('article.library-card .library-art img');
                return img?.complete && img.naturalWidth > 0;
            }""")
            await expect(poster).to_have_css('visibility', 'hidden')
            await page.evaluate('window.releaseLibraryPosters()')
            await expect(poster).to_be_visible()
            assert await poster.evaluate('e => e.parentElement.getBoundingClientRect().height') == art_height
            await poster.hover()
            await page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
            await expect(poster).to_have_css('transform', 'none')
            await page.mouse.move(0, 0)
            await poster.evaluate('e => { window.firstLibraryPoster = e; }')
            await cards.nth(2).evaluate('e => { window.posterUpgradeCard = e; }')
            await expect(cards.first.locator('.library-year')).to_have_text('2019-02-05')
            await expect(cards.get_by_text('已入库', exact=True)).to_have_count(0)
            await expect(cards.first.locator('.library-kind')).to_have_text('MOVIE')
            await expect(cards.nth(1).locator('.library-kind')).to_have_text('TV')
            await expect(cards.nth(1).get_by_text('无封面', exact=True)).to_be_visible()
            await expect(cards.nth(2).get_by_text('无封面', exact=True)).to_be_visible()
            await expect(page.locator('.library-page nav, .library-page select')).to_have_count(0)
            await expect(page.get_by_text('仅显示已入库', exact=True)).to_have_count(0)
            await expect(load_button).to_have_count(0)
            for width, columns, dark in [(1440, 6, False), (1024, 5, False), (768, 4, False), (640, 3, True), (390, 2, True), (320, 2, False)]:
                await page.set_viewport_size({'width': width, 'height': 900})
                await page.wait_for_function('(w) => innerWidth === w', arg=width)
                await page.evaluate('(dark) => document.documentElement.classList.toggle("dark", dark)', dark)
                await expect(page.locator('.library-tools')).to_have_css('border-radius', '12px')
                segments = page.get_by_role('group', name='影视类型', exact=True)
                await expect(segments.locator('.segment-icon')).to_have_count(3)
                assert await segments.evaluate('e => new Set([...e.children].map(child => child.offsetTop)).size === 1'), (path, width, 'library segments should fit in one row')
                await expect(cards.first.locator('.library-art')).to_have_css('aspect-ratio', '2 / 3')
                computed_columns = await page.locator('.library-grid').evaluate('e => getComputedStyle(e).gridTemplateColumns.split(" ").length')
                assert computed_columns == columns, (path, width, computed_columns)
                assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (path, width)
                if width == 390:
                    controls = page.locator('.library-tools button, .mobile-nav a, .mobile-nav button')
                    assert await controls.evaluate_all('''nodes => nodes.length > 3 && nodes.every(node =>
                        getComputedStyle(node).getPropertyValue('-webkit-tap-highlight-color') === 'rgba(0, 0, 0, 0)')'''), path
                if width in (1440, 390, 320):
                    await folder.press('ArrowDown')
                    await expect(folders).to_be_focused()
                    await expect(folders.get_by_role('option', selected=True)).to_have_text('全部媒体库')
                    if width == 390:
                        await expect(folders.get_by_role('option', selected=True)).to_have_css('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)')
                    await expect(folders).to_have_css('border-radius', '10px')
                    box = await folders.bounding_box()
                    assert box and 0 <= box['x'] and box['x'] + box['width'] <= width, (path, width, box)
                    if width in (1440, 390):
                        await page.screenshot(path=f'library-{route_name}-picker-{width}.png')
                    await folders.press('Escape')
                    await expect(folders).to_have_count(0)
                    await expect(folder).to_be_focused()
                    await expect(folder).to_have_css('outline-width', '2px')
                    if width == 390:
                        nav = page.locator('.mobile-nav')
                        await expect(nav).to_have_css('transform', 'none')
                        await page.evaluate('window.scrollTo(0, 600)')
                        await page.wait_for_function("() => document.querySelector('.mobile-nav').classList.contains('mobile-nav-lifted')")
                        await page.wait_for_function("() => document.querySelector('.mobile-nav').getBoundingClientRect().top >= innerHeight - 1")
                        await page.evaluate('window.scrollTo(0, 120)')
                        await page.wait_for_function("() => !document.querySelector('.mobile-nav').classList.contains('mobile-nav-lifted')")
                        await page.evaluate('window.scrollTo(0, 0)')
            assert len(requests) == before + 1, 'do not request the next page while the footer is far away'
            fail_next = route_name == 'member'
            await grid_end.scroll_into_view_if_needed()
            if fail_next or route_name == 'member':
                await expect(grid_end.get_by_role('alert')).to_contain_text('无法连接 Emby 服务器')
                await expect(cards).to_have_count(PAGE_SIZE)
                assert requests[-1][1]['start'] == str(PAGE_SIZE)
                await grid_end.get_by_role('button', name='重试', exact=True).click()
            await expect(name).to_have_text(NAMES[:2 * PAGE_SIZE])
            assert requests[-1][1]['start'] == str(PAGE_SIZE)
            assert await poster.evaluate('e => e === window.firstLibraryPoster && e.hasAttribute("data-ready")')
            assert await cards.nth(2).evaluate('e => e === window.posterUpgradeCard')
            await expect(cards.nth(2).locator('.library-art img')).to_have_count(1)
            await expect(page.locator('.library-loading')).to_have_count(0)
            await grid_end.scroll_into_view_if_needed()
            await expect(name).to_have_text(NAMES)
            assert requests[-1][1]['start'] == str(2 * PAGE_SIZE)
            await expect(grid_end).to_have_count(0)
            await page.get_by_role('button', name='电影', exact=True).click()
            await expect(cards).to_have_count(PAGE_SIZE)
            await expect(count).to_have_text('50 部')
            assert requests[-1][1]['kind'] == 'movie' and requests[-1][1]['start'] == '0'
            await folder.press('ArrowDown')
            await folders.press('End')
            await folders.press('Enter')
            await expect(folder).to_have_text('剧集媒体库')
            await expect(page.get_by_text('没有匹配的入库资源', exact=True)).to_be_visible()
            await page.get_by_role('button', name='剧集', exact=True).click()
            await expect(cards).to_have_count(3)
            assert requests[-1][1]['library'] == 'tv'
            search = page.get_by_role('searchbox', name='搜索片库')
            await search.fill('漫长')
            await expect(name).to_have_text(['漫长的季节'])
            assert requests[-1][1]['q'] == '漫长'
            await page.get_by_role('button', name='全部', exact=True).click()
            await folder.click()
            await folders.get_by_role('option', name='全部媒体库').click()
            await mode.click()
            await page.get_by_role('option', name='按 TMDB ID').click()
            await expect(search).to_be_focused()
            await expect(cards).to_have_count(PAGE_SIZE)
            await search.fill('bad')
            await expect(search).to_have_attribute('aria-invalid', 'true')
            await expect(page.get_by_role('button', name='搜索', exact=True)).to_be_disabled()
            await search.fill('535167')
            await search.press('Enter')
            await expect(name).to_have_text(['流浪地球'])
            assert requests[-1][1].get('tmdb') == '535167' and 'q' not in requests[-1][1]
            await search.fill('99999999')
            await search.press('Enter')
            await expect(page.get_by_text('没有匹配的入库资源', exact=True)).to_be_visible()
            assert await cards.count() == 0
            await page.get_by_role('button', name='清空搜索词').click()
            await expect(cards).to_have_count(PAGE_SIZE)
            # Every visited filter is cached; the folder switch is the next real request.
            fail_next = True
            await folder.click()
            await folders.get_by_role('option', name='电影媒体库').click()
            await expect(page.get_by_role('alert')).to_contain_text('无法连接 Emby 服务器')
            await page.get_by_role('button', name='重试', exact=True).click()
            await expect(cards).to_have_count(PAGE_SIZE)
            assert requests[-1][1].get('library') == 'film'
        assert not errors and not external, (errors, external)
        print('PASS: static first load, decoded posters, no hover zoom, stable paging and poster upgrades, six widths, filters, and retry')
        await browser.close()


if __name__ == '__main__':
    asyncio.run(main())
