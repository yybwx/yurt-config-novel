class NanyouNovelSource extends NovelSource {
    name = '男友小说';
    key = 'nanyou';
    version = '1.0.1';
    url = 'https://raw.githubusercontent.com/yybwx/yurt-config-novel/main/nanyou.js';
    capabilities = ['discover', 'categories', 'bookMetadata'];
    base = 'https://www.nanyou25.com';
    categoriesById = {'xiaoyuan': '校园言情', 'dushi': '都市言情', 'gudai': '古代言情',
        'luoman': '罗曼史', 'danmei': '耽美', 'baihe': '百合', 'tongren': '同人',
        'qihuan': '奇幻玄幻', 'wangyou': '网游竞技', 'kehuan': '科幻异能',
        'kongbu': '恐怖灵异', 'jingsong': '惊悚推理', 'wuxia': '武侠仙侠',
        'lishi': '历史军事', 'chuanyue': '穿越重生', 'qita': '综合其它'};

    validId(id) { return typeof id === 'string' && /^[0-9]{1,9}$/.test(id); }

    bookUrl(id) { return this.base + '/book/' + id + '/'; }

    // The site serves GBK pages and expects GBK form bodies in searches.
    encodeGbkQuery(value) {
        return Array.from(new Uint8Array(Convert.encodeGbk(value)))
            .map(b => '%' + b.toString(16).padStart(2, '0').toUpperCase()).join('');
    }

    async html(url) {
        const response = await Network.fetchBytes('GET', url,
            {Referer: this.base + '/', Accept: 'text/html', 'http_client': 'dart:io'}, null);
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：男友小说请求失败 ' + url);
        return Convert.decodeGbk(response.body);
    }

    // Each result row carries title, author, latest chapter and intro.
    parseSearchBooks(markup) {
        const doc = new HtmlDocument(markup), books = [], seen = new Set();
        try {
            for (const box of doc.querySelectorAll('.bookbox')) {
                const link = box.querySelector('h4.bookname a, .bookname a');
                const match = (link ? link.attributes.href : '').match(/(?:https?:\/\/www\.nanyou25\.com)?\/book\/(\d{1,9})\/?$/);
                const title = link ? link.text.trim() : '';
                if (!match || !title || seen.has(match[1])) continue;
                seen.add(match[1]);
                const author = (box.querySelector('.author') || {text: ''}).text.replace(/^作者[：:]/, '').trim();
                const intro = (box.querySelector('.update') || {text: ''}).text.replace(/^简介[：:]/, '').replace(/\s+/g, ' ').trim();
                books.push({id: match[1], title, author,
                    description: intro.length > 300 ? intro.substring(0, 300) : intro,
                    url: this.bookUrl(match[1])});
            }
        } finally { doc.dispose(); }
        return books;
    }

    async search(keyword, cursor) {
        if (cursor != null) throw new Error('男友小说搜索结果只有一页');
        const q = keyword.trim();
        if (!q) throw new Error('请输入搜索关键词');
        const response = await Network.fetchBytes('POST',
            this.base + '/modules/article/search.php',
            {Referer: this.base + '/', Accept: 'text/html',
                'Content-Type': 'application/x-www-form-urlencoded', 'http_client': 'dart:io'},
            Convert.encodeUtf8('searchkey=' + this.encodeGbkQuery(q) + '&action=login'));
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：男友小说搜索失败');
        return {books: this.parseSearchBooks(Convert.decodeGbk(response.body)), nextCursor: null, notice: ''};
    }

    cleanDescription(text) {
        let value = text.replace(/\s+/g, ' ').trim();
        value = value.replace(/(?:^|&)nbsp;/g, ' ');
        return value.trim();
    }

    async loadNovelInfo(id) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        const markup = await this.html(this.bookUrl(id));
        const doc = new HtmlDocument(markup);
        try {
            const heading = doc.querySelector('.booktitle');
            if (!heading || !heading.text.trim()) throw new Error('小说详情结构已变化');
            const fields = (doc.querySelector('.booktag') || {text: ''}).text.replace(/\u00a0/g, ' ');
            const authorNode = doc.querySelector('.booktag a[title]');
            // A redirected error page keeps no author link nor word count.
            if (!authorNode && !/万字|字数|状态/.test(fields)) {
                throw new Error('小说详情页未返回书籍信息');
            }
            const intro = doc.querySelector('.bookintro');
            const cover = doc.querySelector('.bookcover img, .bookintro img');
            const updated = (doc.querySelector('.booktime') || {text: ''}).text.replace(/更新时间[：:]/, '').trim();
            const wordCount = doc.querySelectorAll('.booktag span.blue')
                .map(node => node.text.trim()).find(value => /字$/.test(value)) || '';
            const category = doc.querySelector('meta[property="og:novel:category"]')?.attributes.content || '';
            return {id, title: heading.text.trim(),
                author: authorNode ? authorNode.text.trim() : '',
                status: (fields.match(/(连载中|已完结|完结|全本)/) || [])[1] || '',
                updated, cover: cover ? this.absolute(cover.attributes.src) : '',
                description: this.cleanDescription(intro ? intro.text : ''),
                url: this.bookUrl(id), metadata: {category, wordCount: wordCount.replace(/字$/, '').trim()}};
        } finally { doc.dispose(); }
    }

    absolute(value) {
        if (!value) return '';
        if (/^https?:/i.test(value)) return value;
        return this.base + '/' + value.replace(/^\//, '');
    }

    // The full catalog sits on the book page: a short descending latest
    // chapter preview first, then the complete ascending list. Only this
    // book's chapters use bare numeric relative hrefs, so scanning the whole
    // page and sorting by chapter id restores the site order.
    parseChapters(markup, id) {
        const doc = new HtmlDocument(markup), chapters = new Map();
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(/^(\d{1,9})\.html$/);
                const title = (link.attributes.title || link.text || '').trim();
                if (!match || !title) continue;
                chapters.set(match[1], title);
            }
        } finally { doc.dispose(); }
        return [...chapters.entries()].sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([cid, title]) => ({id: cid, title,
                url: this.base + '/book/' + id + '/' + cid + '.html'}));
    }

    async loadCatalog(id, cursor) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        if (cursor != null) throw new Error('男友小说目录只有一页');
        const chapters = this.parseChapters(await this.html(this.bookUrl(id)), id);
        if (!chapters.length) throw new Error('目录未返回章节，不能标为完整');
        return {chapters, nextCursor: null, complete: true};
    }

    // Chapters use <br> lines; tolerate <p> paragraphs on mixed pages.
    parseParagraphs(fragment) {
        const blocks = [];
        const normalized = fragment.replace(/<\/p>/gi, '<br/>');
        for (const part of normalized.split(/<br\s*\/?>/i)) {
            const text = part.replace(/<[^>]*>/g, '')
                .replace(/&nbsp;/gi, ' ').replace(/\u00a0/g, ' ')
                .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
                .replace(/&quot;/gi, '"').replace(/&#0?39;/g, '\'')
                .replace(/&amp;/gi, '&')
                .replace(/\s+/g, ' ').trim();
            if (text) blocks.push(text);
        }
        return blocks;
    }

    // Chapter pages are numbered {cid}.html then {cid}_2.html, {cid}_3.html...;
    // only a same-chapter link with a higher suffix continues the chapter.
    async loadChapter(id, cid, cursor) {
        if (!this.validId(id) || !/^[0-9]{1,9}$/.test(cid)) throw new Error('无效章节地址');
        let page = 1;
        if (cursor != null) {
            page = Number(cursor);
            if (!Number.isSafeInteger(page) || page < 2 || page > 10000) throw new Error('无效正文续页');
        }
        const url = this.base + '/book/' + id + '/' + cid + (page >= 2 ? '_' + page : '') + '.html';
        const markup = await this.html(url);
        const doc = new HtmlDocument(markup);
        let fragment = '', nextCursor = null;
        try {
            const container = doc.querySelector('#rtext');
            if (!container) throw new Error('章节正文结构已变化');
            fragment = container.innerHTML;
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(
                    new RegExp('(?:https?://www\\.nanyou25\\.com)?/book/' + id + '/' + cid + '_(\\d{1,4})\\.html'));
                if (match && Number(match[1]) > page && (!nextCursor || Number(match[1]) < Number(nextCursor))) {
                    nextCursor = match[1];
                }
            }
        } finally { doc.dispose(); }
        const paragraphs = this.parseParagraphs(fragment);
        if (!paragraphs.length) throw new Error('章节没有可读正文');
        const blocks = paragraphs.map((text, index) => ({
            id: cid + ':' + page + ':' + index, type: 'text', text}));
        return {schemaVersion: 1, blocks, nextCursor, complete: !nextCursor,
            hasMissingContent: false, notice: ''};
    }

    homeSection(markup, heading) {
        const start = markup.search(new RegExp('<h[1-4][^>]*>\\s*' + heading + '\\s*</h[1-4]>'));
        if (start < 0) return '';
        const rest = markup.substring(start);
        const end = rest.substring(heading.length + 10).search(/<h[1-4][^>]*>|<footer/i);
        return end < 0 ? rest : rest.substring(0, end + heading.length + 10);
    }

    parseSectionBooks(markup) {
        const doc = new HtmlDocument(markup), books = [], seen = new Set();
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(/(?:https?:\/\/www\.nanyou25\.com)?\/book\/(\d{1,9})\/?$/);
                const title = link.text.trim();
                if (!match || !title || title === '阅读' || seen.has(match[1])) continue;
                seen.add(match[1]);
                books.push({id: match[1], title, url: this.bookUrl(match[1])});
            }
        } finally { doc.dispose(); }
        return books;
    }

    async discover(kind, cursor) {
        if (kind === 'popular') {
            if (cursor != null) throw new Error('该栏目只有一页');
            const books = this.parseSectionBooks(await this.html(this.base + '/top.html'));
            if (!books.length) throw new Error('排行榜结构已变化');
            return {books, nextCursor: null};
        }
        if (kind === 'new' || kind === 'latest') {
            if (cursor != null) throw new Error('该栏目只有一页');
            const markup = await this.html(this.base + '/');
            const books = this.parseSectionBooks(this.homeSection(markup, kind === 'new' ? '最新小说' : '最近更新'));
            if (!books.length) throw new Error('首页栏目结构已变化');
            return {books, nextCursor: null};
        }
        if (!kind.startsWith('category:')) throw new Error('未知小说栏目');
        const category = kind.substring(9);
        const title = this.categoriesById[category];
        if (!title) throw new Error('未知小说分类');
        const page = Number(cursor || '1');
        if (!Number.isInteger(page) || page < 1 || page > 10000) throw new Error('无效分页');
        const url = this.base + '/' + category + (page >= 2 ? '-' + page : '') + '.html';
        const markup = await this.html(url);
        const books = this.parseSectionBooks(markup);
        // Out-of-range pages answer 200 with an empty list; that ends paging.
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
