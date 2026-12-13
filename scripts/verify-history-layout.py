"""Member and admin history browser regression; run after sh scripts/build.sh."""
import asyncio
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from playwright.async_api import async_playwright, expect

ROOT = Path(__file__).resolve().parents[1] / 'apps/web/dist'
PANEL = 'http://panel.test'
CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
ITEMS = [
    dict(key='film-1', recordId=1, itemId='161738', tmdbId='1291595', type='Movie', title='星际穿越', episode=None, name=None,
         season=None, canGroupSeries=False,
         poster='/api/img/movie-poster?h=360', plays=5, lastAt='2026-11-22 14:03:05', positionSec=31,
         runtimeSec=6355, percent=0, status='watching', player='Emby Theater'),
    dict(key='episode-3', recordId=3, itemId='3160811', tmdbId='146339', type='Episode', title='漫长的季节', episode='S03E10',
         season=3, canGroupSeries=True,
         name='第十集', poster='/api/img/broken-poster?h=360', plays=1, lastAt='2026-11-22 13:29:12',
         positionSec=1394, runtimeSec=1528, percent=91, status='done', player='客厅电视'),
]


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=CHROME, headless=True)
        page = await browser.new_page(reduced_motion='reduce', timezone_id='Asia/Shanghai', locale='zh-CN')
        items = [dict(item) for item in ITEMS]
        admin_items = [
            dict(ITEMS[0], playing=True, userId='hong', user='小红'),
            dict(ITEMS[1], playing=False, userId='ming', user='小明', status='watching', poster='/api/img/series-poster?h=360'),
            dict(ITEMS[0], key='no-tmdb', recordId=7, title='未知影片', playing=False, userId='li', user='小李', tmdbId=None),
        ]
        viewers = [{'id': row['userId'], 'name': row['user']} for row in admin_items]
        history_requests = 0
        admin_requests = []
        actions = []
        browser_errors = []
        page.on('pageerror', lambda error: browser_errors.append(str(error)))
        failed = False

        async def route(r):
            nonlocal history_requests
            path = urlsplit(r.request.url).path
            if path == '/api/me/plays':
                history_requests += 1
                if failed:
                    await r.fulfill(status=500, json={'error': '记录暂不可用'})
                else:
                    await r.fulfill(json={'items': items, 'total': sum(x['plays'] for x in items), 'hours': .4 if items else 0})
            elif path == '/api/admin/plays':
                user = parse_qs(urlsplit(r.request.url).query).get('user', [''])[0]
                admin_requests.append(user)
                visible = [row for row in admin_items if not user or row['userId'] == user]
                await r.fulfill(json={'items': visible, 'viewers': viewers, 'stats': {'plays': 7, 'people': 3, 'hours': 2}})
            elif path in ('/api/me/plays/action', '/api/admin/plays/action'):
                assert r.request.method == 'POST'
                action = r.request.post_data_json
                actions.append((path, action))
                rows = items if '/me/' in path else admin_items
                selected = next(i for i in rows if i['recordId'] == action['recordId'])
                if action['action'] == 'mark':
                    selected['status'] = action['status']
                else:
                    rows.remove(selected)
                await r.fulfill(json={'ok': True, 'affected': 1})
            elif path in ('/api/img/movie-poster', '/api/img/series-poster'):
                await r.fulfill(path=str(ROOT / 'emby-console-favicon.png'))
            elif path == '/api/img/broken-poster':
                await r.fulfill(status=404, body='not a poster')
            elif path == '/api/setup/status':
                await r.fulfill(json={'needsSetup': False})
            elif path.startswith('/api/'):
                await r.fulfill(json={'loggedIn': True, 'role': 'member', 'name': '小明', 'username': 'demo', 'emby': True, 'ok': True})
            else:
                asset = ROOT / path.lstrip('/')
                await r.fulfill(path=str(asset if asset.is_file() else ROOT / 'index.html'))

        await page.route(f'{PANEL}/**', route)
        await page.add_init_script('''(() => {
            window.copied = [];
            window.clipboardMode = 'api';
            Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => {
                if (window.clipboardMode !== 'api') throw new Error('clipboard unavailable');
                window.copied.push(['api', text]);
            } } });
            document.execCommand = (command) => {
                if (command !== 'copy' || window.clipboardMode !== 'fallback') return false;
                window.copied.push(['fallback', document.activeElement.value]);
                return true;
            };
        })()''')
        await page.goto(f'{PANEL}/history')
        await page.get_by_role('heading', name='观影记录', exact=True).wait_for()
        cards = page.locator('.record-card')
        menu = page.get_by_role('group', name='剧集操作', exact=True)
        tabs = ['全部', '电视剧', '电影', '播放中', '已播完']

        async def respond_to_confirmation(button, text, accept):
            async def settle(dialog):
                try:
                    assert dialog.type == 'confirm' and text in dialog.message, dialog.message
                finally:
                    if accept:
                        await dialog.accept()
                    else:
                        await dialog.dismiss()
            async with page.expect_event('dialog') as confirmation:
                click = asyncio.create_task(button.click())
                await settle(await confirmation.value)
            await click

        async def check_layout(width, theme, screenshot_prefix):
            await page.set_viewport_size({'width': width, 'height': 900})
            await page.wait_for_function('(width) => innerWidth === width', arg=width)
            cover_width = '96px' if width >= 640 else '80px'
            await expect(cards.first.locator('.record-cover')).to_have_css('width', cover_width)
            await expect(cards.first).to_have_css('border-radius', '16px')
            segments = page.locator('.record-segments')
            await expect(segments.locator('.segment-icon')).to_have_count(5)
            assert await segments.evaluate('e => new Set([...e.children].map(child => child.offsetTop)).size === 1'), (theme, width, 'history segments should fit in one row')
            assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (theme, width)
            if width in (1440, 390):
                await page.screenshot(path=f'{screenshot_prefix}-{theme}-{width}.png', full_page=True)

        await expect(cards).to_have_count(2)
        await expect(page.locator('.record-segments button')).to_have_text(tabs)
        await expect(cards.first.get_by_role('button', name='更多选项')).to_have_count(0)
        await expect(cards.first.get_by_role('button', name='删除', exact=True)).to_be_enabled()
        await expect(cards.nth(1).get_by_role('button', name='更多选项')).to_be_enabled()
        await expect(page.locator('.record-count')).to_contain_text('2 / 2')
        await expect(cards.first.locator('.record-duration > span')).to_have_text('00:31 / 1:45:55')
        await expect(cards.first.locator('.record-duration strong')).to_have_text('0.5%')
        await expect(cards.nth(1).locator('.record-duration strong')).to_have_text('91.2%')
        await expect(cards.first.get_by_text('观看中 (0%)',exact=True)).to_be_visible()
        await expect(cards.nth(1).get_by_text('已播完', exact=True)).to_be_visible()
        await expect(cards.nth(1).get_by_text('S03E10', exact=True)).to_be_visible()
        await expect(cards.first.locator('time')).to_have_text(re.compile(r'2026-11-22 \d\d:\d\d:\d\d'))
        await expect(cards.first.locator('img')).to_have_attribute('src', ITEMS[0]['poster'])
        await page.wait_for_function('document.querySelector("img.record-art").naturalWidth > 0')
        await expect(cards.nth(1).locator('.record-art.blank')).to_be_visible()
        await expect(page.locator('.record-meta')).to_have_count(2)
        await expect(cards.first).not_to_contain_text(re.compile(r'看过\s*5\s*次|161738'))
        movie_copy = cards.first.get_by_role('button', name='复制 TMDB 编号 1291595')
        await movie_copy.click()
        await expect(movie_copy).to_have_attribute('data-copy-state', 'copied')
        assert await page.evaluate('window.copied') == [['api', '1291595']]
        for theme in ('light', 'dark'):
            await page.evaluate('(dark) => document.documentElement.classList.toggle("dark", dark)', theme == 'dark')
            for width in (1440, 768, 390, 320):
                await check_layout(width, theme, 'history')
        count = page.locator('summary.record-count')
        await count.focus()
        await page.keyboard.press('Enter')
        await expect(page.locator('.record-summary')).to_contain_text('6 次')
        assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        await page.keyboard.press('Enter')
        await expect(page.locator('.record-summary')).not_to_be_visible()

        search = page.get_by_role('searchbox', name='搜索观影记录')
        await search.fill('146339')
        await expect(cards).to_have_count(1)
        await expect(cards.first.get_by_role('heading')).to_have_text('漫长的季节')
        await page.get_by_role('button', name='清除搜索', exact=True).click()
        await expect(search).to_be_focused()
        await page.get_by_role('button', name='电视剧', exact=True).click()
        await page.get_by_role('button', name='播放中', exact=True).click()
        await expect(page.get_by_role('heading', name='未找到符合条件的观影记录')).to_be_visible()
        await page.get_by_role('button', name='重置筛选').click()
        await expect(cards).to_have_count(2)
        await page.get_by_role('button', name='标记完成', exact=True).click()
        await expect(cards.first).to_have_attribute('data-status', 'done')
        await cards.first.get_by_role('button', name='标记未播完', exact=True).click()
        await expect(cards.first).to_have_attribute('data-status', 'watching')
        assert [body for _, body in actions] == [
            {'recordId': 1, 'action': 'mark', 'scope': 'item', 'status': 'done'},
            {'recordId': 1, 'action': 'mark', 'scope': 'item', 'status': 'watching'},
        ]
        more = cards.nth(1).get_by_role('button', name='更多选项')
        await more.click()
        await expect(menu.get_by_role('button', name='标记第 3 季完成')).to_be_visible()
        await expect(menu.get_by_role('button', name='删除整部剧记录')).to_be_visible()
        await page.keyboard.press('Escape')
        await expect(menu).to_have_count(0)
        await expect(more).to_be_focused()
        await respond_to_confirmation(cards.first.get_by_role('button', name='删除', exact=True), '不会删除 Emby 媒体文件', False)
        assert len(actions) == 2

        items[1]['poster'] = '/api/img/series-poster?h=360'
        await page.get_by_role('button', name='刷新', exact=True).click()
        await expect(cards.nth(1).locator('img')).to_have_attribute('src', items[1]['poster'])
        failed = True
        await page.get_by_role('button', name='刷新', exact=True).click()
        await expect(page.get_by_role('alert')).to_have_text('记录暂不可用')
        await expect(cards).to_have_count(2)
        failed = False
        items.clear()
        await page.get_by_role('button', name='刷新', exact=True).click()
        await expect(page.get_by_role('heading', name='暂无观影记录', exact=True)).to_be_visible()
        before = history_requests
        async with page.expect_response(lambda res: urlsplit(res.url).path == '/api/me/plays' and res.request.method == 'GET') as refreshed:
            await page.get_by_role('button', name='刷新记录', exact=True).click()
        assert (await refreshed.value).ok
        await expect(page.get_by_role('button', name='刷新', exact=True)).to_be_enabled()
        assert history_requests == before + 1
        print('PASS: member history layout, progress, TMDB search/copy, removed count and Emby ID, independent filters, mark and poster recovery')

        await page.goto(f'{PANEL}/admin/playback')
        await page.get_by_role('heading', name='观影记录', exact=True).wait_for()
        await expect(cards).to_have_count(3)
        await expect(page.locator('.record-count')).to_contain_text('3 / 3')
        await expect(cards.first).to_have_attribute('data-status', 'watching')
        await expect(page.locator('.record-segments button')).to_have_text(tabs)
        selector = page.get_by_role('button', name=re.compile('^选择用户：'))
        viewers_menu = page.get_by_role('listbox', name='选择用户')
        await expect(selector).to_have_text('全部用户')
        await selector.press('ArrowDown')
        await expect(viewers_menu).to_be_focused()
        await expect(viewers_menu.get_by_role('option')).to_have_text(['全部用户', '小红', '小明', '小李'])
        await expect(viewers_menu.get_by_role('option', selected=True)).to_have_text('全部用户')
        await viewers_menu.press('Escape')
        await expect(selector).to_be_focused()
        await expect(cards.first).not_to_contain_text(re.compile(r'看过\s*5\s*次|161738'))
        await expect(cards.last.locator('.record-tmdb')).to_have_count(0)
        await expect(cards.first.locator('.record-meta')).to_contain_text('小红')
        await expect(page.locator('.record-mark')).to_have_count(3)
        for theme in ('light', 'dark'):
            await page.evaluate('(dark) => document.documentElement.classList.toggle("dark", dark)', theme == 'dark')
            for width in (1440, 768, 390, 320):
                await check_layout(width, theme, 'admin-history')

        await page.evaluate("window.clipboardMode = 'fallback'")
        series_copy = cards.nth(1).get_by_role('button', name='复制 TMDB 编号 146339')
        await series_copy.focus()
        await page.keyboard.press('Enter')
        await expect(series_copy).to_have_attribute('data-copy-state', 'copied')
        await expect(series_copy).to_be_focused()
        assert await page.evaluate('window.copied') == [['fallback', '146339']]
        await page.evaluate("window.clipboardMode = 'failed'")
        await series_copy.click()
        await expect(series_copy).to_have_attribute('data-copy-state', 'failed')
        assert await page.evaluate('window.copied') == [['fallback', '146339']]
        await page.get_by_role('button', name='电影', exact=True).click()
        await expect(cards).to_have_count(2)
        await page.get_by_role('button', name='全部', exact=True).click()
        await page.get_by_role('searchbox', name='搜索观影记录').fill('小明')
        await expect(cards).to_have_count(1)
        await expect(cards.first.get_by_role('heading')).to_have_text('漫长的季节')
        await page.get_by_role('searchbox', name='搜索观影记录').fill('1291595')
        await expect(cards).to_have_count(1)
        await expect(cards.first.get_by_role('heading')).to_have_text('星际穿越')
        await page.get_by_role('button', name='清除搜索', exact=True).click()
        await selector.click()
        await viewers_menu.get_by_role('option', name='小明', exact=True).click()
        await expect(cards).to_have_count(1)
        await expect(cards.first.get_by_role('heading')).to_have_text('漫长的季节')
        assert admin_requests[-1] == 'ming'
        assert await cards.first.locator('.record-meta').get_by_text('小明', exact=True).count() == 0
        for theme, width in [('dark', 320), ('light', 1440)]:
            await page.evaluate('(dark) => document.documentElement.classList.toggle("dark", dark)', theme == 'dark')
            await page.set_viewport_size({'width': width, 'height': 900})
            await page.wait_for_function('(width) => innerWidth === width', arg=width)
            await cards.first.get_by_role('button', name='更多选项').click()
            await expect(menu.get_by_role('button')).to_have_count(6)
            bounds = await menu.bounding_box()
            assert bounds and bounds['x'] >= 0 and bounds['x'] + bounds['width'] <= width and bounds['y'] >= 0 and bounds['y'] + bounds['height'] <= 900
            await page.screenshot(path=f'admin-series-menu-{theme}-{width}.png')
            await page.keyboard.press('Escape')
            await expect(menu).to_have_count(0)
        await cards.first.get_by_role('button', name='更多选项').click()
        await respond_to_confirmation(menu.get_by_role('button', name='标记第 3 季完成'), '「小明」', True)
        await expect(cards.first).to_have_attribute('data-status', 'done')
        assert actions[-1] == ('/api/admin/plays/action', {'recordId': 3, 'action': 'mark', 'scope': 'season', 'status': 'done'})
        await cards.first.get_by_role('button', name='更多选项').click()
        await respond_to_confirmation(menu.get_by_role('button', name='删除整部剧记录'), '整部剧', True)
        await expect(cards).to_have_count(0)
        assert actions[-1] == ('/api/admin/plays/action', {'recordId': 3, 'action': 'delete', 'scope': 'series'})
        await expect(page.get_by_role('status').filter(has_text='已删除 1 条播放记录')).to_be_visible()
        await selector.click()
        await viewers_menu.get_by_role('option', name='全部用户', exact=True).click()
        await expect(cards).to_have_count(2)
        await respond_to_confirmation(cards.first.get_by_role('button', name='删除', exact=True), '「小红」', True)
        await expect(cards).to_have_count(1)
        assert actions[-1] == ('/api/admin/plays/action', {'recordId': 1, 'action': 'delete', 'scope': 'item'})
        assert not browser_errors, browser_errors
        print('PASS: shared five filters, admin selects members or all, film delete, series action scopes, confirmation and keyboard/viewport checks')
        await browser.close()


if __name__ == '__main__':
    asyncio.run(main())
