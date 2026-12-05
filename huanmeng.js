class HuanmengNovelSource extends NovelSource {
    name = '幻梦轻小说';
    key = 'huanmeng';
    apiVersion = 1;
    version = '1.0.1';
    minAppVersion = '1.6.3';
    url = 'https://raw.githubusercontent.com/yybwx/yurt-config-novel/main/huanmeng.js';
    capabilities = ['discover', 'categories', 'bookMetadata'];
    base = 'https://www.huanmengacg.com';
    categoriesById = {'1': '校园', '2': '青春', '3': '恋爱', '4': '治愈', '5': '群像',
        '6': '竞技', '7': '音乐', '8': '美食', '9': '旅行', '10': '欢乐向',
        '11': '经营', '12': '职场'};

    validId(id) { return typeof id === 'string' && /^[0-9]{1,8}$/.test(id); }

    bookUrl(id) { return this.base + '/index.php/book/info/' + id; }

    chapterUrl(id, cid) {
        return this.base + '/index.php/book_read_' + id + '_' + cid + '.html';
    }

    percentEncode(value) {
        return Array.from(new Uint8Array(Convert.encodeUtf8(value)))
            .map(b => '%' + b.toString(16).padStart(2, '0').toUpperCase()).join('');
    }

    async html(url) {
        const response = await Network.fetchBytes('GET', url,
            {Referer: this.base + '/', Accept: 'text/html', 'http_client': 'dart:io'}, null);
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：幻梦轻小说请求失败 ' + url);
        const markup = Convert.decodeUtf8(response.body);
        if (!markup) throw new Error('幻梦轻小说页面为空');
        return markup;
    }

    // Book cards repeat the same info link for the title and a "书籍详情"
    // button; keep the titled variant and dedupe by id.
    parseBooks(markup) {
        const doc = new HtmlDocument(markup), books = [], seen = new Set();
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(
                    /(?:https?:\/\/www\.huanmengacg\.com)?\/index\.php\/book\/info\/(\d{1,8})\/?$/);
                const title = (link.attributes.title || link.text).trim()
                    .replace(/立刻阅读$/, '').trim();
                if (!match || !title || title === '书籍详情' || seen.has(match[1])) continue;
                seen.add(match[1]);
                books.push({id: match[1], title, url: this.bookUrl(match[1])});
            }
        } finally { doc.dispose(); }
        return books;
    }

    // Search is a plain GET form; results stay on one page.
    async search(keyword, cursor) {
        if (cursor != null) throw new Error('幻梦轻小说搜索结果只有一页');
        const q = keyword.trim();
        if (!q) throw new Error('请输入搜索关键词');
        const markup = await this.html(this.base + '/index.php/book/search?action=search&key='
            + this.percentEncode(q));
        const books = this.parseBooks(markup);
        return {books, nextCursor: null,
            notice: books.length ? '幻梦轻小说搜索结果只有一页。' : '没有找到相关小说。'};
    }

    async loadNovelInfo(id) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        const markup = await this.html(this.bookUrl(id));
        const doc = new HtmlDocument(markup);
        try {
            // Book facts ship as og:novel meta tags; a live page always has them.
            const meta = {};
            for (const tag of doc.querySelectorAll('meta')) {
                const key = tag.attributes.property || '';
                if (key.indexOf('og:novel:') === 0 || key === 'og:description' || key === 'og:image') {
                    meta[key] = (tag.attributes.content || '').trim();
                }
            }
            const title = meta['og:novel:book_name'];
            if (!title || !meta['og:novel:author']) throw new Error('小说详情页未返回书籍信息');
            const image = meta['og:image'];
            const cover = image
                ? (image.indexOf('http') === 0 ? image : this.base + '/' + image.replace(/^\//, ''))
                : '';
            return {id, title, author: meta['og:novel:author'],
                status: meta['og:novel:status'] || '',
                cover, description: meta['og:description'] || '',
                url: this.bookUrl(id),
                metadata: {tags: (meta['og:novel:category'] || '').split(/[\s、，,]+/).filter(Boolean)}};
        } finally { doc.dispose(); }
    }

    // The full catalog lives in one hidden ul on the book page; its DOM order is
    // the reading order (chapter ids are not monotonic). Long works split each
    // 话 into numbered parts that keep their own titles.
    async loadCatalog(id, cursor) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        if (cursor != null) throw new Error('无效目录续页');
        const markup = await this.html(this.bookUrl(id));
        const doc = new HtmlDocument(markup);
        const chapters = [];
        try {
            const list = doc.querySelector('#all-chapters-raw');
            if (!list) throw new Error('目录结构已变化');
            for (const link of list.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(
                    /(?:https?:\/\/www\.huanmengacg\.com)?\/index\.php\/book_read_\d{1,8}_(\d{1,8})\.html$/);
                const rawTitle = link.text.trim();
                if (!match || !rawTitle) continue;
                // Volume prefixes like "第一卷 幼年期" ride inside chapter titles.
                const parts = rawTitle.match(/^(第[0-9一二三四五六七八九十百千两]+[卷部集])\s*(.+)$/);
                const volume = parts ? parts[1] : '';
                const title = parts ? parts[2].trim() : rawTitle;
                chapters.push({id: match[1], title, volume,
                    url: this.chapterUrl(id, match[1])});
            }
        } finally { doc.dispose(); }
        if (!chapters.length) throw new Error('目录未返回章节，不能标为完整');
        return {chapters, nextCursor: null, complete: true};
    }

    async loadChapter(id, cid, cursor) {
        if (!this.validId(id) || !/^[0-9]{1,8}$/.test(cid)) throw new Error('无效章节地址');
        if (cursor != null) throw new Error('无效正文续页');
        const markup = await this.html(this.chapterUrl(id, cid));
        const doc = new HtmlDocument(markup);
        const blocks = [];
        try {
            const content = doc.querySelector('#content');
            if (!content) throw new Error('正文结构已变化');
            // Real text ships as <p style="order:N">…</p> pairs; takedown pages
            // keep empty shells and render the removal notice as a paragraph.
            const pattern = /<p[^>]*>([\s\S]*?)<\/p>/gi;
            let match;
            while ((match = pattern.exec(content.innerHTML)) !== null) {
                const text = match[1].replace(/<[^>]*>/g, '').replace(/\u00a0/g, ' ')
                    .replace(/\s+/g, ' ').trim();
                if (!text || /已下架|进群了解更多/.test(text)) continue;
                blocks.push({id: cid + ':' + blocks.length, type: 'text', text});
            }
        } finally { doc.dispose(); }
        // Takedown removals keep the page shell but drop every paragraph.
        if (!blocks.length) throw new Error('章节没有可读正文，可能已被站点下架');
        return {schemaVersion: 1, blocks, nextCursor: null, complete: true,
            hasMissingContent: false, notice: ''};
    }

    // Home feeds sit between their own <h2> headings.
    homeSection(markup, heading) {
        const start = markup.search(new RegExp('<h2[^>]*>\\s*' + heading + '\\s*</h2>'));
        if (start < 0) return '';
        const rest = markup.substring(start);
        const end = rest.substring(heading.length + 10).search(/<h2[^>]*>|<footer/i);
        return end < 0 ? rest : rest.substring(0, end + heading.length + 10);
    }

    async discover(kind, cursor) {
        const feeds = {popular: '热门书籍', new: '本周好书', latest: '最近更新'};
        if (kind in feeds) {
            if (cursor != null) throw new Error('该栏目只有一页');
            const books = this.parseBooks(
                this.homeSection(await this.html(this.base + '/'), feeds[kind]));
            if (!books.length) throw new Error('首页栏目结构已变化');
            return {books, nextCursor: null};
        }
        if (!kind.startsWith('category:')) throw new Error('未知小说栏目');
        const category = kind.substring(9);
        if (!this.categoriesById[category]) throw new Error('未知小说分类');
        const page = Number(cursor || '1');
        if (!Number.isInteger(page) || page < 1 || page > 10000) throw new Error('无效分页');
        const markup = await this.html(this.base + '/index.php/book/category/tags/'
            + category + '/page/' + page);
        const books = this.parseBooks(markup);
        // Out-of-range pages render an empty list; that ends the walk.
        if (!books.length) return {books: [], nextCursor: null};
        return {books, nextCursor: String(page + 1)};
    }

    categories() {
        return Object.entries(this.categoriesById).map(([id, title]) => ({id, title}));
    }

    imageHeaders() {
        return {Accept: 'image/*', Referer: this.base + '/'};
    }
}
