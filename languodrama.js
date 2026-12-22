export const meta = {
  id: "languodrama",
  name: "蓝果短剧",
  version: "0.1.1",
  protocol: 1,
  description: "蓝果短剧内容源：分类、搜索、详情、分集与在线播放。",
  author: "Community",
  homepage: "https://languodrama.com/",
  mature: true,
  linkDomains: ["languodrama.com", "www.languodrama.com"],
  defaultHeaders: {
    Referer: "https://languodrama.com/"
  },
  timeouts: { read: 25, playback: 45 }
};

const BASE = "https://languodrama.com";
const UA = "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";
const TAGS = [
  ["ai-drama", "AI短剧"], ["urban", "都市"], ["xiaoyuan", "校园"],
  ["qihuan", "奇幻"], ["zhichang", "职场"], ["sm", "SM"],
  ["gufeng", "古风"], ["xianxia", "仙侠"], ["rural", "乡村"],
  ["youth", "青春"], ["mystery", "悬疑"], ["dananzhu", "大男主"]
];

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function str(v) { return v == null ? "" : String(v).trim(); }
function pageNum(cursor) {
  const n = Number(cursor || 1);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 10000) : 1;
}
function unwrap(value) {
  if (value && typeof value === "object" && value.data && typeof value.data === "object") {
    if (value.status === 1 || value.status === "1" || value.code === 0) return value.data;
  }
  return value;
}
function fail(hg, message, code = "UPSTREAM_ERROR") {
  throw new hg.PluginError(code, message);
}
async function request(hg, path, ctx, options = {}) {
  const res = await hg.http.fetch({
    url: path.startsWith("https://") ? path : BASE + path,
    method: options.method || "GET",
    headers: {
      Accept: "application/json, text/plain, */*",
      "User-Agent": UA,
      ...(options.headers || {})
    },
    ...(options.body ? { body: { json: options.body } } : {}),
    responseType: options.responseType || "json",
    timeoutMs: options.timeoutMs || 20000,
    retry: options.retry ?? 1,
    signal: ctx?.signal
  });
  if (!res.ok) {
    if (res.status === 404) fail(hg, "蓝果内容不存在或页面已下架", "NOT_FOUND");
    fail(hg, "蓝果服务器暂时无法响应（HTTP " + res.status + "）");
  }
  return options.responseType === "text" ? res.data : unwrap(res.data);
}
function normalizeItem(raw) {
  if (!raw || typeof raw !== "object" || !raw.id) return null;
  const id = str(raw.id);
  const coverRaw = Number(raw.content_type) === 2
    ? (raw.wide_cover || raw.cover || raw.cover_full || raw.cover_url || raw.poster || raw.image)
    : (raw.cover || raw.cover_full || raw.wide_cover || raw.cover_url || raw.poster || raw.image || (Array.isArray(raw.cover_fallbacks) ? raw.cover_fallbacks[0] : ""));
  let cover = str(coverRaw);
  if (cover.startsWith("//")) cover = "https:" + cover;
  else if (cover.startsWith("/")) cover = BASE + cover;
  else if (cover.startsWith("http://")) cover = "https://" + cover.slice(7);
  const tags = Array.isArray(raw.tag_links) && raw.tag_links.length
    ? raw.tag_links.map(x => str(x?.name)).filter(Boolean)
    : Array.isArray(raw.tags) ? raw.tags.map(x => str(typeof x === "string" ? x : x?.name)).filter(Boolean) : [];
  const item = {
    id, title: str(raw.title) || ("作品 " + id), type: "short",
    description: str(raw.description), tags,
    score: num(raw.score, 0),
    episodeCount: Math.max(0, num(raw.episode_count || raw.total_episodes, 0)),
    status: raw.is_finished ? "finished" : "ongoing"
  };
  if (/^https:\/\//i.test(cover) && !/cover-placeholder/i.test(cover)) {
    item.cover = { url: cover, transform: {
      type: "aes-cbc", key: "ZjVkOTY1ZGY3NTMzNjI3MA==",
      iv: "OTdiNjAzOTRhYmMyZmJlMQ==", padding: "pkcs7"
    }};
  }
  return item;
}
function pageResult(data, page, items) {
  const p = data?.pagination || {};
  const pages = Math.max(0, num(p.pages, 0));
  const current = Math.max(1, num(p.page, page));
  return {
    items: items.filter(Boolean),
    next: pages > current ? String(current + 1) : null
  };
}
function mediaIdFromUrl(url) {
  try {
    const u = new URL(url);
    if (!["languodrama.com", "www.languodrama.com"].includes(u.hostname)) return null;
    const m = /^\/video\/(\d+)(?:\/ep-(\d+))?\/?$/.exec(u.pathname);
    return m ? { mediaId: m[1], episodeId: m[2] || "1" } : null;
  } catch { return null; }
}
function videoFormat(url) {
  const u = url.toLowerCase();
  if (u.includes(".m3u8")) return "hls";
  if (u.includes(".mpd")) return "dash";
  return "progressive";
}

export default function (hg) {
  async function listVideos(path, page, ctx) {
    const data = await request(hg, path, ctx);
    const raw = Array.isArray(data?.items) ? data.items : [];
    return pageResult(data, page, raw.map(normalizeItem));
  }
  async function detail(id, ctx) {
    const data = await request(hg, "/api/videos/" + encodeURIComponent(id), ctx);
    if (!data || !data.id) fail(hg, "蓝果没有返回作品详情", "UPSTREAM_CHANGED");
    const rawEpisodes = Array.isArray(data.episodes) ? data.episodes : [];
    const episodes = rawEpisodes
      .map((ep, i) => ({
        id: str(ep?.ep_num || i + 1),
        index: Math.max(1, num(ep?.ep_num, i + 1)),
        title: str(ep?.title) || ("第" + (ep?.ep_num || i + 1) + "集"),
        durationSec: Math.max(0, num(ep?.duration, 0)),
        locked: num(ep?.status, 1) === 0
      }))
      .filter(ep => ep.id)
      .sort((a, b) => a.index - b.index);
    if (!episodes.length) {
      const count = Math.max(1, num(data.episode_count || data.total_episodes, 1));
      for (let i = 1; i <= count; i++) episodes.push({ id: String(i), index: i, title: "第" + i + "集" });
    }
    const item = normalizeItem(data);
    return {
      ...item,
      playlists: [{ id: "main", label: "默认线路", episodes }]
    };
  }
  return {
    media: {
      async getDetail({ id }, ctx) {
        return detail(str(id), ctx);
      },
      async resolvePlayback({ mediaId, episodeId, reason, codecs }, ctx) {
        const id = str(mediaId);
        const ep = Math.max(1, num(episodeId, 1));
        if (!/^\d+$/.test(id)) fail(hg, "无效的蓝果作品编号", "INVALID_ARGUMENT");
        const data = await request(
          hg,
          "/api/videos/" + encodeURIComponent(id) + "/play?ep=" + ep + "&page_texts=0",
          ctx,
          { timeoutMs: 30000, retry: reason === "refresh" ? 1 : 1 }
        );
        const streams = [];
        const main = str(data?.video_url);
        const hevc = str(data?.video_url_hevc);
        const add = (url, label, codec) => {
          if (!url.startsWith("https://")) return;
          streams.push({
            url,
            format: videoFormat(url),
            kind: "media",
            label,
            ...(codec ? { codec } : {}),
            headers: { Referer: BASE + "/video/" + id + "/" }
          });
        };
        if (hevc && (codecs || []).includes("hevc")) add(hevc, "HEVC", "hevc");
        if (main) add(main, "自动");
        if (!streams.length && hevc) add(hevc, "HEVC", "hevc");
        if (!streams.length) {
          if (data?.locked || data?.status === 0) fail(hg, "该剧集暂时无法播放或需要解锁", "CONTENT_LOCKED");
          fail(hg, "蓝果未返回有效的视频播放地址", "UPSTREAM_CHANGED");
        }
        return {
          streams,
          durationSec: Math.max(0, num(data?.duration, 0))
        };
      },
      matchUrl({ url }) { return mediaIdFromUrl(url); }
    },
    search: {
      async search({ query, cursor }, ctx) {
        const q = str(query);
        const page = pageNum(cursor);
        if (!q) return { items: [], next: null };
        const data = await request(
          hg,
          "/api/search?q=" + encodeURIComponent(q) + "&type=video&page=" + page + "&size=20",
          ctx
        );
        return pageResult(data, page, (data?.items || []).map(normalizeItem));
      }
    },
    catalog: {
      getCategories() {
        return [
          { id: "all", label: "全部短剧", sorts: [
            { id: "new", label: "最新更新" }, { id: "hot", label: "当前热播" }
          ]},
          { id: "original", label: "蓝果原创", sorts: [
            { id: "new", label: "最新更新" }, { id: "hot", label: "当前热播" }
          ]},
          { id: "gv", label: "GV", sorts: [
            { id: "new", label: "最新更新" }, { id: "hot", label: "当前热播" }
          ]},
          { id: "topics", label: "题材分类", children: TAGS.map(([id, label]) => ({ id: "tag:" + id, label })) }
        ];
      },
      async list({ categoryId, sort, cursor }, ctx) {
        const page = pageNum(cursor);
        const order = sort === "new" ? "new" : "hot";
        let path;
        if (categoryId === "gv") {
          const route = order === "hot" ? "/gv/hot/" : "/gv/";
          const html = await request(hg, route + (page > 1 ? page + "/" : ""), ctx, { responseType: "text" });
          const cards = [];
          const seen = new Set();
          // Prefer card containers, but do not depend on a specific tag or attribute order.
          const blocks = html.match(/<(?:article|div|li)\\b[^>]*class=["'][^"']*(?:ll-card|video-card|drama-card|movie-card)[^"']*["'][\\s\\S]*?<\\/(?:article|div|li)>/gi) || [];
          for (const block of blocks) {
            const href = (block.match(/href=["']([^"']*\\/video\\/\\d+\\/?[^"']*)["']/i) || [])[1] || "";
            const id = (href.match(/\\/video\\/(\\d+)/) || [])[1];
            if (!id || seen.has(id)) continue;
            seen.add(id);
            const title = ((block.match(/<h[1-6][^>]*>([\\s\\S]*?)<\\/h[1-6]>/i) || [])[1] ||
              (block.match(/<a[^>]*href=["'][^"']*\\/video\\/\\d+[^"']*["'][^>]*>([\\s\\S]*?)<\\/a>/i) || [])[1] || "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim();
            const imgTag = (block.match(/<img\\b[^>]*>/i) || [])[0] || "";
            const image = (imgTag.match(/(?:data-src|data-original|data-lazy-src|src)=["']([^"']+)/i) || [])[1] || "";
            const cover = image.startsWith("//") ? "https:" + image : image.startsWith("/") ? BASE + image : image;
            cards.push({ id, title: title || ("GV " + id), cover, content_type: 2 });
          }
          // Last-resort anchor parser for pages whose card markup has changed.
          if (!cards.length) {
            const links = html.match(/<a\\b[^>]*href=["'][^"']*\\/video\\/(\\d+)\\/?[^"']*["'][^>]*>[\\s\\S]*?<\\/a>/gi) || [];
            for (const link of links) {
              const id = (link.match(/\\/video\\/(\\d+)/) || [])[1];
              if (!id || seen.has(id)) continue;
              seen.add(id);
              const title = link.replace(/^[\\s\\S]*?>/, "").replace(/<[^>]+>/g, "").trim();
              const imgTag = (link.match(/<img\\b[^>]*>/i) || [])[0] || "";
              const image = (imgTag.match(/(?:data-src|data-original|src)=["']([^"']+)/i) || [])[1] || "";
              const cover = image.startsWith("//") ? "https:" + image : image.startsWith("/") ? BASE + image : image;
              cards.push({ id, title: title || ("GV " + id), cover, content_type: 2 });
            }
          }
          return { items: cards, next: cards.length >= 17 ? String(page + 1) : null };
        } else if (categoryId === "original") {
          path = "/api/videos?is_original=1&page=" + page + "&size=20&sort=" + order;
        } else if (str(categoryId).startsWith("tag:")) {
          const slug = str(categoryId).slice(4);
          if (!TAGS.some(([id]) => id === slug)) fail(hg, "不支持的题材分类", "INVALID_ARGUMENT");
          path = "/api/videos/tag/" + encodeURIComponent(slug) + "?page=" + page + "&size=20&sort=" + order;
        } else {
          path = "/api/videos?page=" + page + "&size=20&sort=" + order;
        }
        return listVideos(path, page, ctx);
      }
    },
    home: {
      async getSections({ cursor }, ctx) {
        const page = pageNum(cursor);
        const [hot, latest] = await Promise.all([
          listVideos("/api/videos?page=" + page + "&size=12&sort=hot", page, ctx),
          listVideos("/api/videos?page=" + page + "&size=12&sort=new", page, ctx)
        ]);
        return {
          items: [
            { id: "hot", title: "当前热播", layout: "row", items: hot.items },
            { id: "latest", title: "最新更新", layout: "row", items: latest.items }
          ],
          next: hot.next
        };
      }
    }
  };
}
