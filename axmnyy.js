class AxmnyyNovelSource extends NovelSource {
    name = '同人小说网';
    key = 'axmnyy';
    version = '1.0.2';
    url = 'https://raw.githubusercontent.com/yybwx/yurt-config-novel/main/axmnyy.js';
    capabilities = ['discover', 'categories', 'bookMetadata'];
    base = 'https://www.axmnyy.com';
    categoriesById = {'dushi': '都市小说', 'yanqing': '言情小说', 'xuanhuan': '玄幻小说',
        'xianxia': '仙侠小说', 'lishi': '历史小说', 'wangyou': '网游小说', 'kehuan': '科幻灵异'};

    validId(id) { return typeof id === 'string' && /^[0-9]{1,10}$/.test(id); }

    bookUrl(id) { return this.base + '/read/' + id + '/'; }

    percentEncode(value) {
        return Array.from(new Uint8Array(Convert.encodeUtf8(value)))
            .map(b => '%' + b.toString(16).padStart(2, '0').toUpperCase()).join('');
    }

    async html(url) {
        const response = await Network.fetchBytes('GET', url,
            {Referer: this.base + '/', Accept: 'text/html', 'http_client': 'dart:io'}, null);
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：同人小说网请求失败 ' + url);
        return Convert.decodeUtf8(response.body);
    }

    // Search is a form POST; the result cards repeat the same read links for
    // cover and title, so entries are deduped by book id.
    async search(keyword, cursor) {
        if (cursor != null) throw new Error('同人小说网搜索结果只有一页');
        const q = keyword.trim();
        if (!q) throw new Error('请输入搜索关键词');
        const response = await Network.fetchBytes('POST', this.base + '/search',
            {Referer: this.base + '/', Accept: 'text/html',
                'Content-Type': 'application/x-www-form-urlencoded', 'http_client': 'dart:io'},
            Convert.encodeUtf8('searchkey=' + this.percentEncode(q)));
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：同人小说网搜索失败');
        const markup = Convert.decodeUtf8(response.body);
        const doc = new HtmlDocument(markup), books = [], seen = new Set();
        try {
            for (const card of doc.querySelectorAll('.book-coverlist')) {
                // Each card repeats its read link for the cover (no title) and
                // the headline; only the headline names the book.
                let link = null;
                for (const candidate of card.querySelectorAll('a')) {
                    const title = (candidate.attributes.title || candidate.text || '').trim();
                    if (title && /\/read\/\d{1,10}\/?$/.test(candidate.attributes.href || '')) {
                        link = candidate;
                        break;
                    }
                }
                const match = (link ? link.attributes.href : '').match(/\/read\/(\d{1,10})\/?$/);
                const title = link ? (link.attributes.title || link.text).trim() : '';
                if (!match || !title || seen.has(match[1])) continue;
                seen.add(match[1]);
                const author = (card.querySelector('.author') || {text: ''}).text.trim();
                const intro = (card.querySelector('.intro') || {text: ''}).text.replace(/\s+/g, ' ').trim();
                books.push({id: match[1], title, author,
                    description: intro.length > 300 ? intro.substring(0, 300) : intro,
                    url: this.bookUrl(match[1])});
            }
        } finally { doc.dispose(); }
        return {books, nextCursor: null, notice: ''};
    }

    async loadNovelInfo(id) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        const markup = await this.html(this.bookUrl(id));
        const doc = new HtmlDocument(markup);
        try {
            const meta = property => {
                const node = doc.querySelector('meta[property="' + property + '"]');
                return node ? (node.attributes.content || '').trim() : '';
            };
            const title = meta('og:novel:book_name') || meta('og:title');
            if (!title) throw new Error('小说详情结构已变化');
            const status = meta('og:novel:status');
            const category = meta('og:novel:category');
            const updated = meta('og:novel:update_time');
            const cover = meta('og:image');
            const description = meta('og:description');
            const wordCount = doc.querySelector('.caption-bookinfo > p span.btn-primary')?.text.trim() || '';
            return {id, title, author: meta('og:novel:author'),
                status: status === '完结' ? '完结' : status, category, updated, cover,
                description: description.replace(/\s+/g, ' ').trim(),
                url: this.bookUrl(id), metadata: {category, wordCount: wordCount.replace(/字$/, '').trim()}};
        } finally { doc.dispose(); }
    }

    parseChapters(markup, id) {
        const doc = new HtmlDocument(markup), chapters = new Map();
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(
                    new RegExp('(?:https?://www\\.axmnyy\\.com)?/read/' + id + '/(\\d{1,10})\\.html'));
                const title = link.text.trim();
                if (!match || !title || title === '...' ) continue;
                if (!chapters.has(match[1])) chapters.set(match[1], title);
            }
        } finally { doc.dispose(); }
        return [...chapters.entries()].sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([cid, title]) => ({id: cid, title,
                url: this.base + '/read/' + id + '/' + cid + '.html'}));
    }

    // Catalog pages live under /txt/{id}/{n}/; continue only into higher
    // numbered pages of the same book.
    nextCatalogPage(markup, id, current) {
        const doc = new HtmlDocument(markup);
        let next = null;
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(
                    new RegExp('(?:https?://www\\.axmnyy\\.com)?/txt/' + id + '/(\\d{1,4})/?$'));
                if (match && Number(match[1]) > current && (!next || Number(match[1]) < Number(next))) {
                    next = match[1];
                }
            }
        } finally { doc.dispose(); }
        return next;
    }

    async loadCatalog(id, cursor) {
        if (!this.validId(id)) throw new Error('无效小说 ID');
        let page = 1;
        if (cursor != null) {
            const match = cursor.match(/^txt:(\d{1,4})$/);
            if (!match) throw new Error('无效目录续页');
            page = Number(match[1]);
        }
        const markup = await this.html(this.base + '/txt/' + id + '/' + page + '/');
        const chapters = this.parseChapters(markup, id);
        if (!chapters.length) throw new Error('目录未返回章节，不能标为完整');
        const next = this.nextCatalogPage(markup, id, page);
        return {chapters, nextCursor: next ? 'txt:' + next : null, complete: !next};
    }

    // The page ships its real body inside $('#booktxthtml').html(x(...)) as
    // AES-CBC ciphertext; the visible static text is only a short decoy.
    // The decrypted bytes are read through a local UTF-8 decoder because the
    // engine bridge cannot round-trip a JS-side buffer back into Convert.
    decodeUtf8Bytes(view) {
        let out = '';
        for (let i = 0; i < view.length; ) {
            const b = view[i];
            if (b < 0x80) { out += String.fromCharCode(b); i += 1; }
            else if (b < 0xE0) { out += String.fromCharCode(((b & 0x1f) << 6) | (view[i + 1] & 0x3f)); i += 2; }
            else if (b < 0xF0) {
                out += String.fromCharCode(((b & 0x0f) << 12) | ((view[i + 1] & 0x3f) << 6) | (view[i + 2] & 0x3f));
                i += 3;
            } else {
                const cp = ((b & 0x07) << 18) | ((view[i + 1] & 0x3f) << 12) |
                    ((view[i + 2] & 0x3f) << 6) | (view[i + 3] & 0x3f);
                out += String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10),
                    0xdc00 + ((cp - 0x10000) & 0x3ff));
                i += 4;
            }
        }
        return out;
    }

    decryptBody(markup) {
        const call = markup.match(/\$\(['"]#booktxthtml['"]\)\.html\(\s*x\(\s*(("(?:[^"\\]|\\.)*")\s*,\s*("(?:[^"\\]|\\.)*")\s*,\s*("(?:[^"\\]|\\.)*"))\s*\)\s*\)/);
        if (!call) return null;
        const dataStr = JSON.parse(call[2]), keyStr = JSON.parse(call[3]), ivStr = JSON.parse(call[4]);
        const ivBytes = new Uint8Array(Convert.decodeBase64(ivStr));
        const encryptedBytes = new Uint8Array(Convert.decodeBase64(dataStr));
        if (!keyStr.length || ivBytes.length !== 16 || encryptedBytes.length < 16 || encryptedBytes.length % 16) return null;
        const plain = new Uint8Array(Convert.decryptAesCbc(
            Convert.decodeBase64(dataStr), Convert.encodeUtf8(keyStr), Convert.decodeBase64(ivStr)));
        // CryptoJS ZeroPadding leaves trailing NUL bytes on the last block.
        let end = plain.length;
        while (end > 0 && plain[end - 1] === 0) end--;
        return this.decodeUtf8Bytes(end === plain.length ? plain : plain.subarray(0, end));
    }

    parseParagraphs(fragment) {
        const blocks = [];
        for (const part of fragment.split(/<\/?p[^>]*>/i)) {
            const text = part.replace(/<[^>]*>/g, '').replace(/\u00a0/g, ' ')
                .replace(/\s+/g, ' ').trim();
            if (text) blocks.push(text);
        }
        return blocks;
    }

    async loadChapter(id, cid, cursor) {
        if (!this.validId(id) || !/^[0-9]{1,10}$/.test(cid)) throw new Error('无效章节地址');
        let page = 1;
        if (cursor != null) {
            page = Number(cursor);
            if (!Number.isSafeInteger(page) || page < 2 || page > 10000) throw new Error('无效正文续页');
        }
        const url = this.base + '/read/' + id + '/' + cid + (page >= 2 ? '_' + page : '') + '.html';
        const markup = await this.html(url);
        const fragment = this.decryptBody(markup);
        if (fragment == null) throw new Error('章节正文未随页下发或结构已变化');
        const paragraphs = this.parseParagraphs(fragment);
        if (!paragraphs.length) throw new Error('章节没有可读正文');
        const blocks = paragraphs.map((text, index) => ({
            id: cid + ':' + page + ':' + index, type: 'text', text}));
        // The next button has no href; only its label tells page from chapter end.
        const button = markup.match(/<a[^>]*next-btn[^>]*>([\s\S]*?)<\/a>/);
        const label = button ? button[1].replace(/<[^>]*>/g, '') : '';
        let nextCursor = null;
        if (label.indexOf('下一页') >= 0 && label.indexOf('下一章') < 0 && page < 10000) {
            nextCursor = String(page + 1);
        }
        return {schemaVersion: 1, blocks, nextCursor, complete: !nextCursor,
            hasMissingContent: false, notice: ''};
    }

    homeSection(markup, heading) {
        const start = markup.search(new RegExp('<div class="panel-heading[^>]*>\\s*(?:<span[^>]*>[^<]*</span>\\s*)?' + heading + '\\s*(?:<span[^>]*>[^<]*</span>|<a\\b[^>]*>[^<]*</a>)?\\s*</div>'));
        if (start < 0) return '';
        const rest = markup.substring(start);
        // Skip past this heading div so the search finds the NEXT boundary.
        const end = rest.substring(1).search(/<div class="panel-heading|<footer/i);
        return end < 0 ? rest : rest.substring(0, end + 1);
    }

    parseSectionBooks(markup) {
        const doc = new HtmlDocument(markup), books = [], seen = new Set();
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(/(?:https?:\/\/www\.axmnyy\.com)?\/read\/(\d{1,10})\/?$/);
                const title = (link.attributes.title || link.text || '').trim();
                if (!match || !title || seen.has(match[1])) continue;
                seen.add(match[1]);
                books.push({id: match[1], title, url: this.bookUrl(match[1])});
            }
        } finally { doc.dispose(); }
        return books;
    }

    async discover(kind, cursor) {
        if (kind === 'popular') {
            if (cursor != null) throw new Error('该栏目只有一页');
            const books = this.parseSectionBooks(await this.html(this.base + '/top/'));
            if (!books.length) throw new Error('排行榜结构已变化');
            return {books, nextCursor: null};
        }
        if (kind === 'new' || kind === 'latest') {
            if (cursor != null) throw new Error('该栏目只有一页');
            const markup = await this.html(this.base + '/');
            const books = this.parseSectionBooks(this.homeSection(markup, kind === 'new' ? '最新入库' : '最近更新'));
            if (!books.length) throw new Error('首页栏目结构已变化');
            return {books, nextCursor: null};
        }
        if (!kind.startsWith('category:')) throw new Error('未知小说栏目');
        const category = kind.substring(9);
        const title = this.categoriesById[category];
        if (!title) throw new Error('未知小说分类');
        if (cursor != null) throw new Error('该栏目只有一页');
        const books = this.parseSectionBooks(await this.html(this.base + '/' + category + '/fenlei/1/'));
        return {books, nextCursor: null};
    }

    categories() {
        return Object.entries(this.categoriesById).map(([id, title]) => ({id, title}));
    }

    imageHeaders() {
        return {Accept: 'image/*', Referer: this.base + '/'};
    }
}
