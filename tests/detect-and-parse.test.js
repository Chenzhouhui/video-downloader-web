'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  extractUrlOrId,
  detectPlatform,
  sanitizeFilename,
  qualityHeight
} = require('../src/parsers/detect');
const {
  encWbi,
  getCorrespondPath,
  performCookieRefresh,
  _setCookieFileForTest
} = require('../src/parsers/bilibili');
const { normalizeDouyinDetail } = require('../src/parsers/douyin');
const { createMediaStore } = require('../src/mediaStore');

test('extractUrlOrId extracts URL from Douyin share copy', () => {
  const copy = '7.46 复制打开抖音，看看【某某的作品】真好看 https://v.douyin.com/L4NpDJ6/ h@o.qe 02/11';
  assert.equal(extractUrlOrId(copy), 'https://v.douyin.com/L4NpDJ6/');
});

test('extractUrlOrId extracts bare BV and av IDs', () => {
  assert.equal(extractUrlOrId('帮我下这个 bv1GJ411x7h7 谢谢'), 'https://www.bilibili.com/video/BV1GJ411x7h7');
  assert.equal(extractUrlOrId('av170001'), 'https://www.bilibili.com/video/av170001');
});

test('detectPlatform recognizes Douyin URLs accurately', () => {
  assert.deepEqual(detectPlatform('https://v.douyin.com/L4NpDJ6/'), {
    kind: 'douyin-short',
    code: 'L4NpDJ6',
    url: 'https://v.douyin.com/L4NpDJ6/'
  });

  const pc = detectPlatform('https://www.douyin.com/video/7424432820954598707');
  assert.equal(pc.kind, 'douyin');
  assert.equal(pc.id, '7424432820954598707');
  assert.equal(pc.subKind, 'video');

  const note = detectPlatform('https://www.iesdouyin.com/share/note/7300000000000000001/');
  assert.equal(note.kind, 'douyin');
  assert.equal(note.subKind, 'note');

  const modal = detectPlatform('https://www.douyin.com/jingxuan?modal_id=7555093909760789812');
  assert.equal(modal.kind, 'douyin');
  assert.equal(modal.id, '7555093909760789812');
});

test('detectPlatform recognizes Bilibili URLs and page numbers', () => {
  const shortRes = detectPlatform('【好听】 https://b23.tv/abcXYZ');
  assert.equal(shortRes.kind, 'bilibili-short');
  assert.equal(shortRes.code, 'abcXYZ');

  const bvRes = detectPlatform('https://www.bilibili.com/video/BV1GJ411x7h7/?p=3&spm_id_from=333');
  assert.equal(bvRes.kind, 'bilibili');
  assert.equal(bvRes.bvid, 'BV1GJ411x7h7');
  assert.equal(bvRes.page, 3);

  const avRes = detectPlatform('https://m.bilibili.com/video/av170001');
  assert.equal(avRes.kind, 'bilibili');
  assert.equal(avRes.aid, 170001);
  assert.equal(avRes.page, 1);
});

test('sanitizeFilename and qualityHeight handle edge cases', () => {
  assert.equal(sanitizeFilename('  a/b:c*d?"<>|  '), 'a_b_c_d_____');
  assert.equal(sanitizeFilename('...'), 'video');
  assert.equal(qualityHeight(720, 1280), 720);
  assert.equal(qualityHeight(1920, 1080), 1080);
});

test('encWbi produces valid wts and w_rid signature', () => {
  const imgKey = '7cd084941338484aae1ad9425b84077c';
  const subKey = '4932caff0ff746eab6f01bf08b70ac45';
  const qs = encWbi({ bvid: 'BV1GJ411x7h7', cid: 137649199 }, imgKey, subKey, 1700000000);
  const sp = new URLSearchParams(qs);
  assert.equal(sp.get('wts'), '1700000000');
  assert.match(sp.get('w_rid'), /^[a-f0-9]{32}$/);

  // 验证与同一输入二次计算结果完全一致
  const qs2 = encWbi({ cid: 137649199, bvid: 'BV1GJ411x7h7' }, imgKey, subKey, 1700000000);
  assert.equal(qs, qs2);
});

test('normalizeDouyinDetail strips /playwm/ watermark and registers media tokens', () => {
  const store = createMediaStore();
  const mockItem = {
    aweme_id: '7424432820954598707',
    desc: '测试无水印视频',
    duration: 15000,
    author: {
      nickname: '测试作者',
      avatar_thumb: { url_list: ['https://example.com/avatar.jpg'] }
    },
    video: {
      cover: { url_list: ['https://example.com/cover.jpg'] },
      play_addr: {
        width: 720,
        height: 1280,
        data_size: 1024000,
        url_list: ['https://example.com/aweme/v1/playwm/?video_id=abc']
      },
      bit_rate: [
        {
          bit_rate: 1200000,
          is_bytevc1: 0,
          gear_name: 'normal_720_0',
          file_cs: 'c:0-100',
          play_addr: {
            width: 720,
            height: 1280,
            data_size: 1024000,
            url_list: ['https://example.com/aweme/v1/playwm/?video_id=abc']
          }
        }
      ]
    }
  };

  const normalized = normalizeDouyinDetail(mockItem, 'video', '7424432820954598707', store);
  assert.equal(normalized.title, '测试无水印视频');
  assert.equal(normalized.variants.length, 1);
  assert.equal(normalized.variants[0].quality, '720P');
  assert.equal(normalized.variants[0].merge, false);

  const mediaEntry = store.getMedia(normalized.variants[0].token);
  assert.ok(mediaEntry);
  assert.equal(mediaEntry.url, 'https://example.com/aweme/v1/play/?video_id=abc');
});

test('getCorrespondPath generates 256-char lowercase hex string', () => {
  const hex = getCorrespondPath(1700000000000);
  assert.match(hex, /^[a-f0-9]{256}$/);
});

test('performCookieRefresh completes full 4-step Bilibili cookie refresh cycle', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdw-bili-test-'));
  const tmpCookieFile = path.join(tmpDir, 'bili-cookie.json');
  fs.writeFileSync(
    tmpCookieFile,
    JSON.stringify({
      cookies: {
        SESSDATA: 'old_sess',
        bili_jct: 'old_jct',
        DedeUserID: '12345',
        buvid3: 'b3',
        buvid4: 'b4'
      },
      refreshToken: 'old_rt',
      user: { uname: 'old_user', mid: 12345, vipType: 2, vipStatus: 1 },
      lastCheckedAt: 0,
      lastRefreshedAt: 0
    }),
    'utf8'
  );

  const origFetch = global.fetch;
  const calls = [];
  _setCookieFileForTest(tmpCookieFile);

  try {
    global.fetch = async (url, init = {}) => {
      const u = String(url);
      const headers = init.headers || {};
      const bodyStr = init.body ? String(init.body) : '';
      calls.push({ url: u, method: init.method || 'GET', headers, bodyStr });

      if (u.startsWith('https://passport.bilibili.com/x/passport-login/web/cookie/info')) {
        assert.match(u, /csrf=old_jct/);
        assert.match(headers.Cookie || '', /SESSDATA=old_sess/);
        return new Response(
          JSON.stringify({ code: 0, data: { refresh: true, timestamp: 1700000000123 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (u.startsWith('https://www.bilibili.com/correspond/1/')) {
        assert.match(headers.Cookie || '', /SESSDATA=old_sess/);
        const hexPart = u.split('/correspond/1/')[1];
        assert.match(hexPart, /^[a-f0-9]{256}$/);
        return new Response(
          '<html><body><div id="1-name">mock_refresh_csrf</div></body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }

      if (u === 'https://passport.bilibili.com/x/passport-login/web/cookie/refresh') {
        assert.equal(init.method, 'POST');
        assert.match(headers.Cookie || '', /SESSDATA=old_sess/);
        const params = new URLSearchParams(bodyStr);
        assert.equal(params.get('csrf'), 'old_jct');
        assert.equal(params.get('refresh_csrf'), 'mock_refresh_csrf');
        assert.equal(params.get('source'), 'main_web');
        assert.equal(params.get('refresh_token'), 'old_rt');

        const respHeaders = new Headers({ 'Content-Type': 'application/json' });
        respHeaders.append('Set-Cookie', 'SESSDATA=new_sess; Path=/; HttpOnly');
        respHeaders.append('Set-Cookie', 'bili_jct=new_jct; Path=/');
        return new Response(
          JSON.stringify({ code: 0, data: { refresh_token: 'new_rt' } }),
          { status: 200, headers: respHeaders }
        );
      }

      if (u === 'https://passport.bilibili.com/x/passport-login/web/confirm/refresh') {
        assert.equal(init.method, 'POST');
        // 必须携带新 Cookie 和新 csrf，并提交旧 refresh_token 作废
        assert.match(headers.Cookie || '', /SESSDATA=new_sess/);
        assert.match(headers.Cookie || '', /bili_jct=new_jct/);
        const params = new URLSearchParams(bodyStr);
        assert.equal(params.get('csrf'), 'new_jct');
        assert.equal(params.get('refresh_token'), 'old_rt');
        return new Response(
          JSON.stringify({ code: 0, message: '0' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (u === 'https://api.bilibili.com/x/web-interface/nav') {
        assert.match(headers.Cookie || '', /SESSDATA=new_sess/);
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              isLogin: true,
              uname: 'refreshed_user',
              mid: 12345,
              vipType: 2,
              vipStatus: 1,
              wbi_img: {
                img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
                sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
              }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      throw new Error('Unexpected fetch URL in test: ' + u);
    };

    const result = await performCookieRefresh(false);
    assert.equal(result.refreshed, true);
    assert.equal(result.status, 'refreshed');
    assert.equal(result.user.uname, 'refreshed_user');
    assert.equal(calls.length, 5);

    const saved = JSON.parse(fs.readFileSync(tmpCookieFile, 'utf8'));
    assert.equal(saved.cookies.SESSDATA, 'new_sess');
    assert.equal(saved.cookies.bili_jct, 'new_jct');
    assert.equal(saved.refreshToken, 'new_rt');
  } finally {
    global.fetch = origFetch;
    _setCookieFileForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
