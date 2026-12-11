import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildActivity } from "../scripts/lib/activity.mjs";
import { attachSourcePaths, chooseArticles, manifestDigestArticles, paperCountFromManifest, parseCurriculum, parseSiteManifest } from "../scripts/lib/extract.mjs";
import { escapeHtml, makeHref, tagHref } from "../scripts/lib/html.mjs";
import { loadConfig } from "../scripts/lib/registry.mjs";
import { eachDate, shanghaiDateKey } from "../scripts/lib/time.mjs";
import { buildSite } from "../scripts/build.mjs";
import { publicationStatus, refreshHub } from "../scripts/refresh.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("北京时间以午夜为界", () => {
  assert.equal(shanghaiDateKey("2026-11-12T15:59:00Z"), "2026-11-12");
  assert.equal(shanghaiDateKey("2026-11-12T16:30:00Z"), "2026-11-13");
  assert.deepEqual(eachDate("2026-11-11", "2026-11-13"), ["2026-11-11", "2026-11-12", "2026-11-13"]);
});

test("课程表里的主题会变成真实标签，而不是另写一句", () => {
  const map = parseCurriculum(`## 第一阶段 · 冬 · 学会看
- **第 1 周 2026-01-04｜光是第一主角** —— 不学参数先学看光。`);
  assert.equal(map.get("2026-01-04").theme, "光是第一主角");
  assert.equal(map.get("2026-01-04").stage, "学会看");
  const articles = chooseArticles({
    id: "weekly",
    topic: "摄影审美",
    tags: ["每周课程"],
    repo: "57cx/aesthetic-weekly",
    branch: "main",
    pagesUrl: "https://57cx.github.io/aesthetic-weekly/",
  }, {
    catalogText: `window.PHOTOGRAPHY_CATALOG=${JSON.stringify({
      weeks: [{ date: "2026-01-04", topics: [{ title: "窗光", photos: ["2026-01-04/窗光/01.jpg"] }] }],
    })};`,
    curriculumText: `## 第一阶段 · 冬 · 学会看
- **第 1 周 2026-01-04｜光是第一主角** —— 不学参数先学看光。`,
    paths: ["2026-01-04/窗光/01.jpg", "2026-02-01/别的/01.jpg"],
  });
  assert.equal(articles.length, 1);
  assert.equal(articles[0].title, "窗光");
  assert.equal(articles[0].summary, "不学参数先学看光。");
  assert.ok(articles[0].tags.includes("光是第一主角"));
  assert.equal(articles[0].url, "https://57cx.github.io/aesthetic-weekly/#week=2026-01-04");
  assert.match(articles[0].image, /2026-01-04\/%E7%AA%97%E5%85%89\/01\.jpg/);
});

test("空的 feed 不会再从文件夹里编出文章", () => {
  const articles = chooseArticles({ id: "s", topic: "审美", repo: "o/r", branch: "main", pagesUrl: "" }, {
    feedJson: JSON.stringify({ articles: [] }),
    paths: ["2026-01-04/窗光/01.jpg"],
  });
  assert.equal(articles.length, 0);
});

test("markdown 文稿、草稿和 RSS 都按原文收录", () => {
  const site = { id: "daily", topic: "审美", repo: "o/r", branch: "main", pagesUrl: "https://57cx.github.io/aesthetics-daily/" };
  const markdown = chooseArticles(site, {
    markdown: [
      { path: "posts/color.md", text: "---\ntitle: 色彩\ndate: 2026-11-12\ntags: 色彩, 光线\nsummary: 先看颜色。\nimage: cover.jpg\n---\n正文" },
      { path: "posts/draft.md", text: "---\ntitle: 草稿\ndraft: true\n---\n隐藏" },
    ],
  });
  assert.equal(markdown.length, 1);
  assert.equal(markdown[0].title, "色彩");
  assert.deepEqual(markdown[0].tags.includes("色彩") && markdown[0].tags.includes("审美"), true);
  assert.match(markdown[0].image, /posts\/cover\.jpg/);
  const feed = chooseArticles(site, {
    feedXml: `<?xml version="1.0"?><rss><channel><item><title>窗光</title><link>https://example.com/a</link><description>一篇短文</description><pubDate>2026-11-12</pubDate><category>光线</category></item></channel></rss>`,
  });
  assert.equal(feed[0].title, "窗光");
  assert.equal(feed[0].url, "https://example.com/a");
  assert.ok(feed[0].tags.includes("光线"));
});

test("没有提交的日子是无更新，读失败不是无更新", () => {
  const bots = [
    { id: "a", bot: "云观 · 审美老师", createdAt: "2026-11-12T01:00:00Z" },
    { id: "b", bot: "衣见 · 穿搭老师", createdAt: "2026-11-13T01:00:00Z" },
    { id: "broken", bot: "观照", createdAt: null, fetchError: true, errorMessage: "暂时无法读取" },
  ];
  const commits = {
    a: [{
      sha: "abcdef1",
      date: "2026-11-12T14:43:00Z",
      message: "Initial commit",
      url: "https://github.com/o/r/commit/abcdef1",
      author: "57cx",
      files: [{ path: "README.md", status: "added" }],
    }],
    b: [],
    broken: [],
  };
  const days = buildActivity({
    bots,
    commitsByBot: commits,
    articlesByBot: { a: [], b: [], broken: [] },
    from: "2026-11-12",
    to: "2026-11-13",
  });
  const nov12 = days.find((day) => day.date === "2026-11-12");
  const yun = nov12.bots.find((bot) => bot.id === "a");
  const yi = nov12.bots.find((bot) => bot.id === "b");
  const broken = nov12.bots.find((bot) => bot.id === "broken");
  assert.equal(yun.commitCount, 1);
  assert.equal(yun.articlesAdded.length, 0);
  assert.equal(yun.changes[0].message, "Initial commit");
  assert.equal(yi.message, "仓库尚未创建");
  assert.equal(broken.message, "暂时无法读取");
  const nov13 = days.find((day) => day.date === "2026-11-13");
  assert.equal(nov13.bots.find((bot) => bot.id === "a").message, "无更新");
  assert.equal(nov13.bots.find((bot) => bot.id === "b").message, "无更新");
});

test("新增文章只算第一次加入的那天", () => {
  const article = { id: "1", title: "窗光", url: "https://example.com/#week=2026-11-07", sourcePath: "2026-11-07/窗光" };
  const commits = [
    { sha: "1111111", date: "2026-11-08T12:00:00Z", files: [{ path: "2026-11-07/窗光/01.jpg", status: "added" }] },
    { sha: "2222222", date: "2026-11-10T14:00:00Z", files: [{ path: "2026-11-07/窗光/note.pdf", status: "modified" }] },
  ];
  const days = buildActivity({
    bots: [{ id: "w", bot: "观照", createdAt: "2026-10-17T15:39:50Z" }],
    commitsByBot: { w: commits.map((commit) => ({ ...commit, message: commit.sha, url: "https://example.com", author: "A" })) },
    articlesByBot: { w: [article] },
    from: "2026-11-08",
    to: "2026-11-10",
  });
  const added = days.find((day) => day.date === "2026-11-08").bots[0];
  const revised = days.find((day) => day.date === "2026-11-10").bots[0];
  assert.equal(added.articlesAdded.length, 1);
  assert.equal(revised.articlesAdded.length, 0);
  assert.equal(revised.commitCount, 1);
  assert.equal(days.find((day) => day.date === "2026-11-09").bots[0].message, "无更新");
});

test("页面会转义提交说明，并带上 Pages 子路径", async () => {
  const out = await mkdtemp(path.join(tmpdir(), "hub-"));
  await buildSite({
    data: {
      title: "涵的学习馆",
      generatedAt: "2026-11-12T04:00:00Z",
      today: "2026-11-12",
      sites: [{
        id: "a",
        name: "每日审美",
        topic: "审美",
        bot: "云观 · 审美老师",
        status: "building",
        cover: "covers/aesthetics.svg",
        intro: "零基础",
        repo: "o/r",
        repoUrl: "https://github.com/o/r",
        pagesLive: false,
        articleCount: 0,
        commitCount: 1,
        lastCommitAt: "2026-11-12T14:43:00Z",
      }],
      articles: [{
        id: "a:1",
        siteId: "a",
        title: "窗光",
        summary: "看光",
        url: "https://example.com/a",
        image: "",
        tags: ["摄影审美"],
        publishedAt: "2026-01-04",
      }],
      activity: [{
        date: "2026-11-12",
        weekday: "星期四",
        bots: [{
          id: "a",
          bot: "云观 · 审美老师",
          state: "updated",
          commitCount: 1,
          articlesAdded: [],
          changes: [{ sha: "abc1234", url: "https://github.com/o/r/commit/abc", message: "<script>alert(1)</script>", author: "57cx" }],
          filesTruncated: false,
        }, {
          id: "worker",
          bot: "worker",
          state: "empty",
          message: "无更新",
          commitCount: 0,
          articlesAdded: [],
          changes: [],
        }],
      }],
    },
    outDir: out,
    base: "/han-learning-hub",
    publicDir: path.join(root, "public"),
    styleFile: path.join(root, "src", "site.css"),
    scriptFile: path.join(root, "src", "site.js"),
  });
  const activity = await readFile(path.join(out, "activity", "index.html"), "utf8");
  const home = await readFile(path.join(out, "index.html"), "utf8");
  assert.match(activity, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(activity.includes("<script>alert(1)</script>"), false);
  assert.match(activity, /无更新/);
  assert.match(activity, /建设中|云观/);
  assert.match(home, /建设中/);
  assert.match(home, /href="\/han-learning-hub\/activity\/"/);
  assert.match(home, /src="\/han-learning-hub\/covers\/aesthetics\.svg"/);
  const tagPage = await readFile(path.join(out, "tags", "摄影审美", "index.html"), "utf8");
  assert.match(tagPage, /窗光/);
  assert.equal(tagHref("/han-learning-hub", "摄影审美"), "/han-learning-hub/tags/%E6%91%84%E5%BD%B1%E5%AE%A1%E7%BE%8E/");
  await rm(out, { recursive: true, force: true });
});

test("site.json 只收录已写入的每日解读，并链到站点当天页面", () => {
  const manifest = parseSiteManifest(JSON.stringify({
    schema_version: 1,
    url: "https://57cx.github.io/robot-grasp-papers/",
    sections: [{ id: "daily", title: "每日前沿", path: "daily.html" }],
    data: {
      daily_index: "data/daily/index.json",
      daily_digest: "data/daily/YYYY-MM-DD.json",
    },
    counts: { papers: 145 },
    latest_digest: null,
  }));
  const site = {
    id: "robot-research",
    topic: "科研：四足+机械臂精细抓取",
    repo: "57cx/robot-grasp-papers",
    branch: "main",
    pagesUrl: "https://57cx.github.io/robot-grasp-papers/",
  };
  assert.equal(paperCountFromManifest(manifest), 145);
  const empty = chooseArticles(site, {
    manifest,
    dailyIndex: { dates: [] },
    digests: {},
    paths: ["2026-01-04/窗光/01.jpg"],
  });
  assert.deepEqual(empty, []);
  const digest = {
    date: "2026-11-13",
    source_query: "data/arxiv_raw/2026-11-13.json",
    overview_zh: "今天核对了一篇。",
    items: [{
      title: "A Real Paper",
      authors: ["A"],
      arxiv_url: "https://arxiv.org/abs/1234.5678",
      categories: ["cs.RO"],
      summary_zh: "问题、方法、结果都来自论文。",
      analysis_zh: "分析",
      relevance_zh: "和硬件有关",
      score: 8,
      priority: "高",
      tags: ["抓取"],
    }],
  };
  const articles = manifestDigestArticles(site, manifest, { dates: ["2026-11-13"] }, { "2026-11-13": digest });
  assert.equal(articles.length, 1);
  assert.equal(articles[0].title, "A Real Paper");
  assert.equal(articles[0].summary, "问题、方法、结果都来自论文。");
  assert.equal(articles[0].url, "https://57cx.github.io/robot-grasp-papers/daily.html?date=2026-11-13");
  assert.equal(articles[0].publishedAt, "2026-11-13");
  assert.ok(articles[0].tags.includes("抓取"));
  assert.equal(publicationStatus({ pagesLive: true, articles: [], paperCount: 145 }), "live");
  assert.equal(publicationStatus({ pagesLive: true, articles: [], paperCount: null }), "building");
  assert.equal(publicationStatus({ pagesLive: true, articles: [{ id: "1" }] }), "live");
  assert.equal(publicationStatus({ pagesLive: false, articles: [{ id: "1" }], paperCount: 145 }), "building");
});

test("Jekyll 文章和 Eleventy 文章能链到已发布页面", () => {
  const aesthetics = {
    id: "aesthetics-daily",
    topic: "审美",
    repo: "57cx/aesthetics-daily",
    branch: "main",
    pagesUrl: "https://57cx.github.io/aesthetics-daily/",
  };
  const lesson = chooseArticles(aesthetics, {
    markdown: [
      {
        path: "_posts/2026-11-12-day-01-liubai.md",
        text: `---
title: "留白：空出来的地方，也在说话"
description: "用两张南宋册页看一件事。"
date: 2026-11-12 09:00:00 +0800
permalink: /days/01/
image: /assets/images/day-01/ma-yuan-watching-deer.jpg
layout: article
category: 基础理论
topic: 留白
---
正文`,
      },
      {
        path: "about.md",
        text: "---\nlayout: page\ntitle: 关于\npermalink: /about/\n---\n介绍",
      },
      {
        path: "categories/foundations.md",
        text: "---\nlayout: category\ntitle: 基础理论\n---\n分类",
      },
    ],
  });
  assert.equal(lesson.length, 1);
  assert.equal(lesson[0].title, "留白：空出来的地方，也在说话");
  assert.equal(lesson[0].url, "https://57cx.github.io/aesthetics-daily/days/01/");
  assert.equal(lesson[0].publishedAt, "2026-11-12");
  assert.match(lesson[0].image, /aesthetics-daily\/assets\/images\/day-01\/ma-yuan-watching-deer\.jpg$/);
  const style = chooseArticles({
    id: "mens-style-guide",
    topic: "穿搭",
    repo: "57cx/mens-style-guide",
    branch: "main",
    pagesUrl: "https://57cx.github.io/mens-style-guide/",
  }, {
    markdown: [{
      path: "src/articles/day-01-proportion.md",
      text: `---
title: 高瘦身材的版型与比例
date: 2026-11-12
summary: 181cm、72kg 空的是厚度不是腰围。
section: 基础原理
seasons:
  - 秋冬
---
<figure><img src="./proportion.svg" alt="示意图"></figure>`,
    }],
  });
  assert.equal(style.length, 1);
  assert.equal(style[0].url, "https://57cx.github.io/mens-style-guide/articles/day-01-proportion/");
  assert.equal(style[0].image, "https://57cx.github.io/mens-style-guide/articles/day-01-proportion/proportion.svg");
  assert.ok(style[0].tags.includes("秋冬"));
  const offline = chooseArticles({
    id: "mens-style-guide",
    topic: "穿搭",
    repo: "57cx/mens-style-guide",
    branch: "main",
    pagesUrl: "",
  }, {
    markdown: [{
      path: "src/articles/day-01-proportion.md",
      text: "---\ntitle: 比例\ndate: 2026-11-12\n---\n正文",
    }],
  });
  assert.match(offline[0].url, /^https:\/\/github.com\/57cx\/mens-style-guide\/blob\/main\/src\/articles\/day-01-proportion\.md$/);
  const indexed = chooseArticles({
    id: "notes",
    topic: "笔记",
    repo: "o/r",
    branch: "main",
    pagesUrl: "https://57cx.github.io/r/",
  }, {
    jsonDocs: [{
      path: "data/posts.json",
      text: JSON.stringify({ posts: [{ title: "第一篇", url: "/notes/1/", date: "2026-11-13", summary: "摘要" }] }),
    }],
  });
  assert.equal(indexed[0].url, "https://57cx.github.io/r/notes/1/");
  const page = chooseArticles(aesthetics, {
    html: [{
      path: "days/02.html",
      text: "<html><head><title>第二天</title></head><body><p>练习重心。</p></body></html>",
    }],
  });
  assert.equal(page[0].title, "第二天");
  assert.equal(page[0].url, "https://57cx.github.io/aesthetics-daily/days/02.html");
});

test("有课程目录时不以零散文稿替换整门课", () => {
  const articles = chooseArticles({
    id: "weekly",
    topic: "摄影审美",
    repo: "57cx/aesthetic-weekly",
    branch: "main",
    pagesUrl: "https://57cx.github.io/aesthetic-weekly/",
  }, {
    catalogText: `window.PHOTOGRAPHY_CATALOG=${JSON.stringify({
      weeks: [{ date: "2026-11-07", topics: [{ title: "窗光", photos: ["2026-11-07/窗光/01.jpg"] }, { title: "霜叶", photos: ["2026-11-07/霜叶/01.jpg"] }] }],
    })};`,
    markdown: [{ path: "2026-11-07/窗光/解读原稿.md", text: "---\ntitle: 窗光\ndate: 2026-11-07\n---\n原稿" }],
  });
  assert.equal(articles.length, 2);
  assert.equal(articles[0].source, "catalog");
});

test("feed 文章对上仓库里的文档，并记在文件第一次加入的那天", () => {
  const site = {
    id: "research-methods",
    topic: "科研方法",
    repo: "57cx/research-methods-guide",
    branch: "main",
    pagesUrl: "https://57cx.github.io/research-methods-guide/",
  };
  const articles = attachSourcePaths(chooseArticles(site, {
    feedJson: JSON.stringify({
      articles: [
        {
          title: "第 1 章　科研到底是什么",
          url: "https://57cx.github.io/research-methods-guide/chapters/ch01-what-is-research/",
          date: "2026-12-10",
          summary: "从做题到做研究。",
          tags: ["入门"],
        },
        {
          title: "工具情报",
          url: "https://57cx.github.io/research-methods-guide/tools/",
          date: "2026-12-10",
          summary: "可搜索的工具清单。",
          tags: ["工具情报"],
        },
      ],
    }),
  }), site, [
    "docs/chapters/ch01-what-is-research.md",
    "docs/tools/index.md",
    "tools.json",
  ]);
  assert.equal(articles[0].sourcePath, "docs/chapters/ch01-what-is-research.md");
  assert.equal(articles[1].sourcePath, "docs/tools/index.md");
  assert.ok(articles[0].tags.includes("科研方法"));
  assert.ok(articles[0].tags.includes("入门"));
  const days = buildActivity({
    bots: [{ id: "research-methods", bot: "研途", createdAt: "2026-12-09T13:29:33Z" }],
    commitsByBot: {
      "research-methods": [
        {
          sha: "aaa1111",
          date: "2026-12-09T14:00:00Z",
          message: "add chapter",
          url: "https://github.com/57cx/research-methods-guide/commit/aaa1111",
          author: "57cx",
          files: [{ path: "docs/chapters/ch01-what-is-research.md", status: "added" }],
        },
        {
          sha: "bbb2222",
          date: "2026-12-10T10:27:12Z",
          message: "chore: 刷新 tools.json（Star/最近更新）",
          url: "https://github.com/57cx/research-methods-guide/commit/bbb2222",
          author: "github-actions[bot]",
          files: [{ path: "tools.json", status: "modified" }],
        },
      ],
    },
    articlesByBot: { "research-methods": articles },
    from: "2026-12-09",
    to: "2026-12-11",
  });
  const created = days.find((day) => day.date === "2026-12-09").bots[0];
  const refreshed = days.find((day) => day.date === "2026-12-10").bots[0];
  const quiet = days.find((day) => day.date === "2026-12-11").bots[0];
  assert.equal(created.articlesAdded.length, 1);
  assert.equal(created.articlesAdded[0].title, "第 1 章 科研到底是什么");
  assert.equal(refreshed.commitCount, 1);
  assert.equal(refreshed.articlesAdded.length, 0);
  assert.match(refreshed.changes[0].message, /tools\.json/);
  assert.equal(quiet.message, "无更新");
});

test("配置只接受完整条目", () => {
  assert.throws(() => loadConfig({ hubRepo: "o/r", sites: [{ id: "a" }] }));
  const config = loadConfig({
    hubRepo: "57cx/han-learning-hub",
    sites: [{ id: "photo", name: "光影", topic: "摄影", bot: "光影 · 摄影老师", status: "upcoming", repo: "" }],
  });
  assert.equal(config.sites[0].status, "upcoming");
});

test("刷新不会把空仓库写成已有文章", async () => {
  const config = loadConfig({
    title: "涵的学习馆",
    hubRepo: "57cx/han-learning-hub",
    basePath: "/han-learning-hub",
    worker: { id: "worker", bot: "worker" },
    sites: [
      { id: "daily", name: "每日审美", topic: "审美", bot: "云观 · 审美老师", repo: "57cx/aesthetics-daily", cover: "covers/aesthetics.svg", intro: "每天一篇" },
      { id: "photo", name: "光影", topic: "摄影", bot: "光影 · 摄影老师", repo: "", status: "upcoming", intro: "即将接入", cover: "covers/photography.svg" },
    ],
  });
  const github = {
    async request(requestPath) {
      if (requestPath.includes("/pages")) return null;
      if (requestPath.includes("/git/trees/")) return { tree: [{ type: "blob", path: "README.md" }] };
      if (requestPath.includes("/commits/")) return null;
      const repo = requestPath.split("/")[2] + "/" + requestPath.split("/")[3];
      return {
        default_branch: "main",
        created_at: repo.endsWith("han-learning-hub") ? "2026-11-12T14:49:41Z" : "2026-11-12T14:42:58Z",
        pushed_at: "2026-11-12T14:43:00Z",
        html_url: `https://github.com/${repo}`,
        description: "",
      };
    },
    async paginate(requestPath) {
      if (requestPath.includes("aesthetics-daily")) {
        return [{ sha: "aaaaaaa" }];
      }
      return [];
    },
  };
  github.request = async function request(requestPath) {
    if (requestPath.endsWith("/commits/aaaaaaa")) {
      return {
        sha: "aaaaaaa",
        html_url: "https://github.com/57cx/aesthetics-daily/commit/aaaaaaa",
        commit: { message: "Initial commit\n\n", author: { name: "57cx", date: "2026-11-12T14:43:00Z" } },
        files: [{ filename: "README.md", status: "added" }],
      };
    }
    if (requestPath.includes("/pages")) return null;
    if (requestPath.includes("/git/trees/")) return { tree: [{ type: "blob", path: "README.md" }] };
    const [, , owner, name] = requestPath.split("/");
    return {
      default_branch: "main",
      created_at: name === "han-learning-hub" ? "2026-11-12T14:49:41Z" : "2026-11-12T14:42:58Z",
      pushed_at: "2026-11-12T14:43:00Z",
      html_url: `https://github.com/${owner}/${name}`,
      description: "",
    };
  };
  const hub = await refreshHub({ config, github, now: new Date("2026-11-12T16:00:00Z") });
  assert.equal(hub.today, "2026-11-13");
  assert.equal(hub.articles.length, 0);
  assert.equal(hub.sites.find((site) => site.id === "daily").status, "building");
  assert.equal(hub.sites.find((site) => site.id === "photo").status, "upcoming");
  const today = hub.activity[0];
  assert.equal(today.date, "2026-11-13");
  assert.equal(today.bots.find((bot) => bot.id === "daily").message, "无更新");
  assert.equal(today.bots.find((bot) => bot.id === "worker").message, "无更新");
  assert.equal(hub.activity.at(-1).bots.find((bot) => bot.id === "daily").changes[0].message, "Initial commit");
  assert.equal(hub.activity.some((day) => day.bots.some((bot) => bot.bot === "光影 · 摄影老师")), false);
  assert.equal(escapeHtml("<ok>"), "&lt;ok&gt;");
  assert.equal(makeHref("/han-learning-hub", "/browse/"), "/han-learning-hub/browse/");
});
