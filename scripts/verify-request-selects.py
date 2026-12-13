"""Exercise request cards, progress panels, filters and the admin status editor."""
import asyncio
import re
from pathlib import Path
from urllib.parse import urlsplit
from playwright.async_api import async_playwright, expect

ROOT = Path(__file__).resolve().parents[1] / 'apps/web/dist'
PANEL = 'http://panel.test'


def row(i, title, kind, status):
    return dict(id=i, title=title, kind=kind, status=status, movieKey=None, original=None,
                year='2025', poster=None, note=None, adminNote=None, version=1, requester='测试成员',
                supporters=1, nudges=1, mineSupport=False, nudgedAt=None, mine=False,
                createdAt=f'2025-01-{i:02d}T12:00:00Z', updatedAt=None, events=[])


async def main():
    rows = [row(1, '冬夜航班', 'movie', 'pending'), row(2, '群星之间', 'series', 'done'), row(3, '云上旅馆', 'series', 'pending')]
    rows[0].update(
        movieKey='movie:123', poster='/test/request-poster', original='Night Flight',
        note='想看原声版，麻烦找一下带中文字幕的版本。', adminNote='正在核对版本，暂未入库。',
        events=[
            dict(id=3, kind='status', status='pending', message='正在核对版本，暂未入库。', created_at='2025-01-03T12:00:00Z'),
            dict(id=2, kind='nudge', status='pending', message=None, created_at='2025-01-02T12:00:00Z'),
            dict(id=1, kind='create', status='pending', message=None, created_at='2025-01-01T12:00:00Z'),
        ],
    )
    rows[1].update(poster='/test/missing-request-poster')
    posts, member_posts, errors, external = [], [], [], []
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True)
        page = await browser.new_page(viewport={'width': 1440, 'height': 900}, reduced_motion='reduce')
        page.on('pageerror', lambda error: errors.append(str(error)))

        async def route(r):
            url = urlsplit(r.request.url)
            path = url.path
            if url.netloc != 'panel.test':
                external.append(url.netloc)
                await r.abort()
            elif path in ('/api/requests', '/api/admin/requests'):
                await r.fulfill(json={'rows': rows})
            elif re.fullmatch(r'/api/requests/\d+', path):
                request = next(r for r in rows if r['id'] == int(path.rsplit('/', 1)[1]))
                await r.fulfill(json={'request': request, 'events': request['events']})
            elif path in ('/api/requests/1/support', '/api/requests/1/nudge'):
                assert r.request.method == 'POST'
                member_posts.append(path.rsplit('/', 1)[1])
                if path.endswith('/support'):
                    rows[0].update(mineSupport=True, supporters=rows[0]['supporters'] + 1)
                else:
                    rows[0].update(nudgedAt='2025-01-04T12:00:00Z', nudges=rows[0]['nudges'] + 1)
                    rows[0]['events'].insert(0, dict(id=4, kind='nudge', status='pending', message=None, created_at=rows[0]['nudgedAt']))
                await r.fulfill(json={'added': True})
            elif path == '/test/request-poster':
                await r.fulfill(path=str(ROOT / 'emby-console-favicon.png'))
            elif path == '/test/missing-request-poster':
                await r.fulfill(status=404, body='missing', content_type='text/plain')
            elif path == '/api/admin/requests/1/status':
                assert r.request.method == 'POST'
                payload = r.request.post_data_json
                posts.append(payload)
                rows[0].update(status=payload['status'], adminNote=payload['message'], version=2)
                await r.fulfill(json={'ok': True})
            elif path == '/api/admin/users':
                await r.fulfill(json=[
                    dict(id='a', name='测试管理员', isAdmin=True, hasPassword=True, online=False),
                    dict(id='b', name='测试观众', isAdmin=False, hasPassword=True, online=True),
                ])
            elif path == '/api/admin/settings':
                await r.fulfill(json=dict(
                    baseUrl='https://emby.example.test', baseUrlSource='panel', apiKeySet=True,
                    apiKeyMasked='****', apiKeySource='panel', embyPublicUrl='', libraryPosterSource='emby',
                    panelUrl=PANEL, adminUser='demo', tmdb=dict(configured=False, source='none', apiKeySet=False,
                                                               apiKeyMasked='', readTokenSet=False, readTokenMasked=''),
                ))
            elif path == '/api/setup/status':
                await r.fulfill(json={'needsSetup': False})
            elif path == '/api/tmdb/status':
                await r.fulfill(json={'configured': True})
            elif path.startswith('/api/'):
                await r.fulfill(json={'loggedIn': True, 'role': 'member', 'name': '测试成员', 'username': 'demo', 'emby': True, 'ok': True})
            else:
                asset = ROOT / path.lstrip('/')
                await r.fulfill(path=str(asset if asset.is_file() else ROOT / 'index.html'))

        await page.route('**/*', route)
        def picker(label):
            return page.get_by_role('button', name=re.compile('^' + label + '：'))

        async def choose(label, option):
            await picker(label).click()
            menu = page.get_by_role('listbox', name=label, exact=True)
            await menu.get_by_role('option', name=option, exact=True).click()
            await expect(menu).to_have_count(0)

        await page.goto(PANEL + '/wanted')
        titles = page.locator('.title-button')
        await expect(titles).to_have_text(['云上旅馆', '群星之间', '冬夜航班'])
        await expect(picker('按求片状态筛选')).to_have_count(0)  # desktop keeps the segmented filters
        status_bar = page.get_by_role('group', name='按求片状态筛选', exact=True)
        await expect(status_bar).to_have_css('border-radius', '12px')
        await expect(status_bar.locator('.segment-icon')).to_have_count(4)
        await expect(status_bar.locator('.tab-count')).to_have_text(['3', '2', '1', '0'])
        await expect(page.get_by_text(re.compile(r'共\s*\d+\s*条求片'))).to_have_count(0)
        await expect(page.get_by_text(re.compile(r'条被催过$'))).to_have_count(0)
        await expect(page.get_by_role('navigation', name='求片分页')).to_have_count(0)
        pending = status_bar.get_by_role('button', name=re.compile(r'^待处理'))
        finished = status_bar.get_by_role('button', name=re.compile(r'^已入库'))
        pending_icon = pending.locator('.segment-icon')
        muted = await pending_icon.evaluate('icon => getComputedStyle(icon).color')
        await pending.click()
        await expect(pending).to_have_attribute('aria-pressed', 'true')
        await expect(pending_icon).not_to_have_css('color', muted)
        await expect(titles).to_have_text(['云上旅馆', '冬夜航班'])
        await page.locator('.plaza-filters').screenshot(path='request-segments-light-1440.png')
        await finished.press('Enter')
        await expect(finished).to_have_attribute('aria-pressed', 'true')
        await expect(finished.locator('.segment-icon')).not_to_have_css('color', muted)
        await expect(pending_icon).to_have_css('color', muted)
        await expect(titles).to_have_text(['群星之间'])
        await status_bar.get_by_role('button', name=re.compile(r'^全部求片')).click()
        await picker('求片排序').press('ArrowDown')
        sort_menu = page.get_by_role('listbox', name='求片排序')
        await expect(sort_menu).to_be_focused()
        await expect(sort_menu.get_by_role('option', selected=True)).to_have_text('最近提交')
        await sort_menu.press('End')
        await sort_menu.press('Enter')
        await expect(picker('求片排序')).to_be_focused()
        await expect(titles).to_have_text(['冬夜航班', '群星之间', '云上旅馆'])

        cards = page.locator('.movie-grid .movie-card')
        first = cards.first
        await expect(first.locator('h2 .title-button')).to_have_text('冬夜航班')
        await expect(first.locator('.card-year')).to_have_text('(2025)')
        await expect(first.locator('.card-art img')).to_be_visible()
        await expect(first.locator('.card-tags > span')).to_have_text(['待处理', 'MOVIE'])
        await expect(cards.nth(1).locator('.card-cover.blank')).to_be_visible()
        await expect(cards.nth(1).locator('.card-tags > span')).to_have_text(['已入库', 'TV'])
        await expect(first.locator('.want-count')).to_have_text('1 人想看')
        await expect(first.locator('.catalog-pill')).to_have_text(re.compile(r'^TMDB\s*123$'))
        actions = first.get_by_role('group', name='求片操作')
        await expect(actions.get_by_role('button')).to_have_text(['同求', '进度'])
        await expect(actions).to_have_css('border-radius', '10px')
        await expect(actions).to_have_css('box-shadow', 'rgba(0, 0, 0, 0.03) 0px 1px 2px 0px')
        for button in await actions.get_by_role('button').all():
            await expect(button).to_have_css('padding', '0px 10px')
            await expect(button).to_have_css('font-size', '12px')
            await expect(button).to_have_css('font-weight', '500')
            await expect(button).to_have_css('line-height', '16px')
        await expect(actions.get_by_role('button').nth(1)).to_have_css('border-left-width', '1px')
        await expect(first.locator('footer .requester .requester-name')).to_have_text(rows[0]['requester'])
        await expect(first.locator('footer .requester time')).to_have_attribute('datetime', rows[0]['createdAt'])
        await expect(first.locator('footer button')).to_have_count(0)
        await expect(cards.get_by_text(re.compile(r'认领|TODB'))).to_have_count(0)
        progress = first.get_by_role('button', name='查看《冬夜航班》的处理进度')
        for width, cols in [(1440, 3), (1280, 3), (1024, 3), (768, 2), (390, 1), (320, 1)]:
            await page.set_viewport_size({'width': width, 'height': 900 if width > 760 else 650})
            await page.wait_for_function('(w) => innerWidth === w', arg=width)
            await page.evaluate('(dark) => document.documentElement.classList.toggle("dark", dark)', width <= 390)
            grid_width, tracks = await page.locator('.movie-grid').evaluate('el => [el.clientWidth, getComputedStyle(el).gridTemplateColumns]')
            assert len(tracks.split()) == cols, (width, grid_width, tracks, cols)
            await expect(first).to_have_css('border-radius', '16px')
            assert await first.evaluate('''card => {
              const rect = selector => card.querySelector(selector).getBoundingClientRect();
              const art = rect('.card-art'), status = rect('.card-status'), kind = rect('.card-kind');
              const actions = rect('.card-actions'), copy = rect('.card-copy'), footer = rect('.card-footer');
              const support = rect('.card-actions .support-btn'), progress = rect('.card-actions .progress-btn');
              return art.left <= status.left && status.right <= kind.left && kind.right <= art.right &&
                status.top >= art.top && status.top - art.top <= 6 &&
                actions.height === 30 && support.height === 28 && progress.height === 28 && support.right === progress.left &&
                actions.left >= copy.left - 1 && actions.right <= copy.right + 1 && actions.bottom <= footer.top;
            }'''), (width, 'poster badges and actions stay in their slots')
            assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
            if width in (1440, 390):
                await page.mouse.move(0, 0)
                await page.screenshot(path=f'request-cards-{width}.png')
                await actions.screenshot(path=f'request-actions-{width}.png')
            await progress.click()
            detail = page.get_by_role('dialog', name='求片进度', exact=True)
            await expect(detail.locator('.request-panel')).to_have_count(3)
            await expect(detail.get_by_role('region', name='求片信息').get_by_role('heading')).to_have_text('冬夜航班')
            await expect(detail.get_by_role('region', name='求片说明').get_by_role('heading')).to_have_text(['求片备注', '管理员回复'])
            await expect(detail.get_by_text('正在核对版本，暂未入库。', exact=True)).to_have_count(1)
            timeline = detail.get_by_role('region', name='处理记录')
            await expect(timeline.locator('.event-row strong')).to_have_text(['更新为「待处理」', '催了一下', '已提交求片'])
            await expect(timeline.locator('[data-latest] .request-event-icon')).to_have_count(1)
            await expect(detail.get_by_role('link', name='在 TMDB 打开 #123（新窗口）')).to_have_count(1)
            assert await detail.locator('.dialog-body').evaluate('el => el.scrollWidth <= el.clientWidth + 1'), width
            await expect(detail.get_by_role('button', name='催一下')).to_be_in_viewport()
            if width in (1440, 390):
                await page.screenshot(path=f'request-progress-{width}.png')
            await page.keyboard.press('Escape')
            await expect(detail).to_have_count(0)
        await first.get_by_role('button', name='同求', exact=True).click()
        support = first.get_by_role('button', name='已同求', exact=True)
        await expect(support).to_be_disabled()
        await expect(actions).to_have_css('height', '30px')
        widths = await actions.get_by_role('button').evaluate_all('buttons => buttons.map(button => button.getBoundingClientRect().width)')
        assert widths[0] > widths[1], 'the longer disabled label fits without changing the rail height'
        await progress.click()
        detail = page.get_by_role('dialog', name='求片进度', exact=True)
        await detail.get_by_role('button', name='催一下', exact=True).click()
        await expect(detail.get_by_role('button', name='已催过', exact=True)).to_be_disabled()
        await expect(detail.locator('.history-list li')).to_have_count(4)
        assert member_posts == ['support', 'nudge'], member_posts
        await detail.get_by_role('button', name='关闭', exact=True).click()
        await cards.nth(1).locator('.progress-btn').click()
        await expect(detail.get_by_text('还没有处理记录。', exact=True)).to_be_visible()
        await expect(detail.locator('.object-cover.blank')).to_be_visible()
        await expect(detail.get_by_role('button', name='催一下', exact=True)).to_have_count(0)
        await detail.get_by_role('button', name='关闭弹窗').click()

        await page.set_viewport_size({'width': 320, 'height': 650})
        await page.evaluate('document.documentElement.classList.add("dark")')
        await expect(picker('按求片状态筛选')).to_be_visible()
        await picker('按求片状态筛选').click()
        status_menu = page.get_by_role('listbox', name='按求片状态筛选')
        await expect(status_menu.get_by_role('option')).to_have_text(['全部求片（3）', '待处理（2）', '已入库（1）', '已放弃（0）'])
        await page.screenshot(path='request-filters-dark-320.png')
        await page.get_by_role('heading', name='求片广场', exact=True).click()
        await expect(status_menu).to_have_count(0)
        await choose('按求片状态筛选', '待处理（2）')
        await expect(titles).to_have_text(['冬夜航班', '云上旅馆'])
        await choose('影视类型', '电影')
        await expect(titles).to_have_text(['冬夜航班'])
        assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        await expect(page.locator('select')).to_have_count(0)

        await page.goto(PANEL + '/admin/requests')
        await expect(cards).to_have_count(3)
        await expect(page.locator('.req-table')).to_have_count(0)
        await expect(page.locator('.plaza-head').get_by_role('searchbox', name='搜索求片')).to_be_visible()
        await expect(page.get_by_role('button', name='添加求片', exact=True)).to_have_count(0)
        await expect(cards.locator('.support-btn')).to_have_count(0)
        await expect(cards.locator('.progress-btn')).to_have_text(['处理'] * 3)
        admin_card = cards.filter(has=page.get_by_role('button', name='处理《冬夜航班》', exact=True))
        await expect(admin_card.locator('.catalog-pill')).to_have_text(re.compile(r'^TMDB\s*123$'))
        await expect(admin_card.locator('.card-nudges')).to_have_text(f"{rows[0]['nudges']} 人催促")
        await expect(admin_card.locator('.requester-name')).to_have_text(rows[0]['requester'])
        for width, cols in [(1440, 3), (1024, 3), (768, 2), (390, 1), (320, 1)]:
            await page.set_viewport_size({'width': width, 'height': 900 if width > 760 else 650})
            await page.wait_for_function('(w) => innerWidth === w', arg=width)
            await page.evaluate('(dark) => document.documentElement.classList.toggle("dark", dark)', width <= 390)
            tracks = await page.locator('.movie-grid').evaluate('el => getComputedStyle(el).gridTemplateColumns')
            assert len(tracks.split()) == cols, (width, tracks, cols)
            await expect(admin_card).to_have_css('border-radius', '16px')
            await expect(admin_card.locator('.card-actions')).to_have_css('height', '30px')
            await expect(admin_card.locator('.progress-btn')).to_have_css('height', '28px')
            assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
            if width in (1440, 390):
                await page.screenshot(path=f'admin-request-cards-{width}.png')
        await choose('影视类型', '电影')
        await expect(titles).to_have_text(['冬夜航班'])
        await choose('求片排序', '最近更新')
        await expect(picker('求片排序')).to_have_text('最近更新')
        await choose('按求片状态筛选', '待处理（2）')
        await page.get_by_role('button', name='处理《冬夜航班》', exact=True).click()
        dialog = page.get_by_role('dialog', name='处理求片')
        status = picker('处理状态')
        editor_menu = page.get_by_role('listbox', name='处理状态')
        await expect(status).to_be_enabled()
        await status.press('ArrowDown')
        await expect(editor_menu.get_by_role('option', selected=True)).to_have_text('待处理')
        await expect(editor_menu).to_have_css('border-radius', '10px')
        bounds = await editor_menu.bounding_box()
        assert bounds and 0 <= bounds['x'] and bounds['x'] + bounds['width'] <= 320
        assert 0 <= bounds['y'] and bounds['y'] + bounds['height'] <= 650
        await page.screenshot(path='request-editor-320.png')
        await editor_menu.press('Escape')
        await expect(dialog).to_be_visible()
        await expect(status).to_be_focused()
        await status.press('ArrowDown')
        await editor_menu.press('Tab')
        await expect(dialog.locator('textarea')).to_be_focused()
        await choose('处理状态', '已入库')
        await expect(status).to_have_text('已入库')
        assert posts == []  # picking a status is not a save
        await dialog.locator('textarea').fill('测试更新')
        await dialog.get_by_role('button', name='保存更新', exact=True).click()
        await expect(dialog.get_by_role('status')).to_contain_text('已保存')
        assert posts == [{'status': 'done', 'message': '测试更新', 'version': 1}], posts
        await expect(page.locator('select')).to_have_count(0)

        rows.extend(row(i, f'测试求片 {i}', 'movie', 'pending') for i in range(4, 14))
        await page.set_viewport_size({'width': 1440, 'height': 900})
        for path, size in (('/wanted', 9), ('/admin/requests', 12)):
            await page.goto(PANEL + path)
            pager = page.get_by_role('navigation', name='求片分页')
            await expect(titles).to_have_count(size)
            await expect(pager).to_contain_text('1 / 2')
            await pager.get_by_role('button', name='下一页').click()
            await expect(titles).to_have_count(13 - size)
            await expect(pager).to_contain_text('2 / 2')
            await expect(pager.get_by_role('button', name='下一页')).to_be_disabled()
            await expect(page.get_by_text(re.compile(r'条被催过$'))).to_have_count(0)
            await expect(page.locator('.page-info')).to_have_count(0)

        await page.set_viewport_size({'width': 320, 'height': 650})
        await page.goto(PANEL + '/admin/members')
        await page.evaluate('document.documentElement.classList.add("dark")')
        users = page.get_by_role('group', name='按成员类型筛选')
        admin = users.get_by_role('button', name=re.compile(r'^管理员'))
        await expect(users.locator('.segment-icon')).to_have_count(3)
        await expect(page.locator('.member-card')).to_have_count(2)
        gray = await admin.locator('.segment-icon').evaluate('icon => getComputedStyle(icon).color')
        await admin.click()
        await expect(admin.locator('.segment-icon')).not_to_have_css('color', gray)
        await expect(page.locator('.member-name-text')).to_have_text('测试管理员')
        assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        await users.screenshot(path='members-segments-dark-320.png')

        await page.goto(PANEL + '/admin/settings')
        sources = page.get_by_role('group', name='片库海报来源')
        emby = sources.get_by_role('radio', name=re.compile(r'^Emby'))
        tmdb = sources.get_by_role('radio', name=re.compile(r'^TMDB'))
        tmdb_icon = sources.locator('.settings-source-option .segment-icon').nth(1)
        await expect(emby).to_be_checked()
        neutral = await tmdb_icon.evaluate('icon => getComputedStyle(icon).color')
        await emby.press('ArrowRight')
        await expect(tmdb).to_be_checked()
        await expect(tmdb_icon).not_to_have_css('color', neutral)
        await expect(page.get_by_role('button', name='保存展示设置')).to_be_enabled()
        assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert not errors and not external, (errors, external)
        print('PASS: shared admin/member request cards, role-specific actions, progress, posters, filters, pagination and explicit admin saves')
        await browser.close()


if __name__ == '__main__':
    asyncio.run(main())
