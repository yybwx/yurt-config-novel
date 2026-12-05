class SyosetuNovelSource extends NovelSource {
    name = '小説家になろう（日文）';
    key = 'syosetu';
    version = '1.0.1';
    url = 'https://raw.githubusercontent.com/yybwx/yurt-config-novel/main/syosetu.js';
    capabilities = ['discover', 'categories', 'comments', 'commentReplies', 'bookMetadata'];
    base = 'https://ncode.syosetu.com';
    apiBase = 'https://api.syosetu.com/novelapi/api/';
    // Genre IDs come from the public なろう novel API.
    genres = {
        101: '異世界〔恋愛〕', 102: '現実世界〔恋愛〕',
        201: 'ハイファンタジー〔ファンタジー〕', 202: 'ローファンタジー〔ファンタジー〕',
        301: '純文学〔文芸〕', 302: 'ヒューマンドラマ〔文芸〕', 303: '歴史〔文芸〕',
        304: '推理〔文芸〕', 305: 'ホラー〔文芸〕', 306: 'アクション〔文芸〕', 307: 'コメディー〔文芸〕',
        401: 'VRゲーム〔SF〕', 402: '宇宙〔SF〕', 403: '空想科学〔SF〕', 404: 'パニック〔SF〕',
        9901: '童話〔その他〕', 9902: '詩〔その他〕', 9903: 'エッセイ〔その他〕',
        9904: 'リプレイ〔その他〕', 9999: 'その他〔その他〕', 9801: 'ノンジャンル〔ノンジャンル〕',
    };
    _commentBooks = new Map();
    _replies = new Map();

    validId(id) { return typeof id === 'string' && /^n[0-9]{4}[a-z]{1,6}$/.test(id); }
    bookUrl(id) { return this.base + '/' + id + '/'; }
    encode(value) {
        return Array.from(new Uint8Array(Convert.encodeUtf8(String(value))))
            .map(b => '%' + b.toString(16).padStart(2, '0').toUpperCase()).join('');
    }
    async get(url) {
        const response = await Network.fetchBytes('GET', url,
            {Accept: 'text/html,application/json', 'http_client': 'dart:io'}, null);
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：なろう请求失败 ' + url);
        if (response.body.length > 4 * 1024 * 1024) throw new Error('なろう页面过大');
        const markup = Convert.decodeUtf8(response.body);
        if (/Just a moment|cf-chl-|Sorry, you have been blocked/.test(markup)) throw new Error('なろう访问受限 ' + url);
        return markup;
    }
    async api(query) {
        const params = Object.assign({out: 'json', lim: 20}, query);
        const value = JSON.parse(await this.get(this.apiBase + '?' + Object.keys(params)
            .map(key => key + '=' + this.encode(params[key])).join('&')));
        if (!Array.isArray(value) || !value[0] || !Number.isSafeInteger(value[0].allcount)) throw new Error('なろう API 结果结构已变化');
        return {total: value[0].allcount, rows: value.slice(1)};
    }
    book(row, includeMetadata = false) {
        const id = String(row.ncode || '').toLowerCase();
        if (!this.validId(id) || typeof row.title !== 'string' || !row.title.trim()) throw new Error('なろう书籍格式已变化');
        const keywords = typeof row.keyword === 'string' ? row.keyword : '';
        const book = {id, title: row.title, author: row.writer || '',
            description: (row.story || '') + (keywords ? '\n标签：' + keywords : ''),
            status: row.end === 0 ? '已完结' : '连载中', updated: row.general_lastup || '', url: this.bookUrl(id)};
        if (!includeMetadata) return book;
        const tags = [...new Set(keywords.split(/\s+/).filter(Boolean))];
        const published = typeof row.general_firstup === 'string' ? row.general_firstup.slice(0, 10) : '';
        return {...book, metadata: {tags, category: this.genres[row.genre] || '',
            wordCount: Number.isSafeInteger(row.length) && row.length >= 0 ? String(row.length) : '',
            published}};
    }
    async list(query, cursor, scope) {
        let offset = 1;
        if (cursor != null) {
            const value = JSON.parse(cursor);
            if (value.scope !== scope || !Number.isSafeInteger(value.offset) || value.offset < 2 || value.offset > 2000) throw new Error('无效なろう列表续页');
            offset = value.offset;
        }
        const result = await this.api(Object.assign({}, query, {st: offset}));
        const books = result.rows.map(row => this.book(row)), next = offset + books.length;
        if (!books.length && offset <= result.total) throw new Error('なろう列表返回空页');
        return {books, nextCursor: next <= result.total && next <= 2000 ? JSON.stringify({scope, offset: next}) : null,
            notice: (next > 2000 && next <= result.total ? '站点 API 最多浏览前2000项，请使用分类缩小范围。' : '') +
                '日文 Web 原文，可能与出版版不同；支持百合标签和原书网址，书名或作者按输入原样检索。'};
    }
    async search(keyword, cursor) {
        const original = keyword.trim();
        if (!original) throw new Error('请输入书名、标签或なろう原书网址');
        const direct = original.match(/^https:\/\/ncode\.syosetu\.com\/(n[0-9]{4}[a-z]{1,6})\/(?:[0-9]+\/)?(?:[?#].*)?$/i);
        const id = direct ? direct[1].toLowerCase() : this.validId(original.toLowerCase()) ? original.toLowerCase() : '';
        if (id) {
            if (cursor != null) throw new Error('网址定位只有一页');
            return {books: [await this.loadNovelInfo(id)], nextCursor: null};
        }
        if (['百合', 'gl', 'yuri', 'ガールズラブ'].includes(original.toLowerCase())) {
            return this.list({isgl: 1, order: 'new'}, cursor, 'search:' + original);
        }
        return this.list({word: original, order: 'new'}, cursor, 'search:' + original);
    }
    async loadNovelInfo(id) {
        if (!this.validId(id)) throw new Error('无效なろう N代码');
        const result = await this.api({ncode: id, lim: 1});
        if (result.rows.length !== 1) throw new Error('なろう作品不存在或未公开搜索');
        const book = this.book(result.rows[0], true);
        if (book.id !== id) throw new Error('なろう作品身份不匹配');
        return book;
    }
    rememberBook(id, markup) {
        const doc = new HtmlDocument(markup);
        try {
            for (const link of doc.querySelectorAll('a')) {
                const match = (link.attributes.href || '').match(/^https:\/\/novelcom\.syosetu\.com\/impression\/list\/ncode\/([0-9]{1,12})\//);
                if (match) {
                    this._commentBooks.delete(id); this._commentBooks.set(id, match[1]);
                    if (this._commentBooks.size > 16) this._commentBooks.delete(this._commentBooks.keys().next().value);
                    return match[1];
                }
            }
        } finally { doc.dispose(); }
        return null;
    }
    canonical(doc, expected) {
        const node = doc.querySelector('link[rel="canonical"]') || doc.querySelector('meta[property="og:url"]');
        const url = node && (node.attributes.href || node.attributes.content || '');
        if (!url || url.split('?')[0] !== expected) throw new Error('なろう页面身份不匹配');
    }
    async loadCatalog(id, cursor) {
        if (!this.validId(id)) throw new Error('无效なろう N代码');
        const value = cursor == null ? {id, page: 1, volume: ''} : JSON.parse(cursor);
        if (value.id !== id || !Number.isSafeInteger(value.page) || value.page < 1 || value.page > 5000 ||
            typeof value.volume !== 'string' || value.volume.length > 2048) throw new Error('无效なろう目录续页');
        const markup = await this.get(this.bookUrl(id) + '?p=' + value.page);
        this.rememberBook(id, markup);
        const doc = new HtmlDocument(markup);
        try {
            this.canonical(doc, this.bookUrl(id));
            const chapters = [], seen = new Set();
            for (const node of doc.querySelectorAll('.p-eplist__chapter-title, .p-eplist__sublist')) {
                if ((node.attributes.class || '').split(/\s+/).includes('p-eplist__chapter-title')) { value.volume = node.text.trim(); continue; }
                const link = node.querySelector('a.p-eplist__subtitle');
                const match = link && (link.attributes.href || '').match(new RegExp('^/' + id + '/([0-9]{1,8})/$'));
                if (!match || !link.text.trim() || seen.has(match[1])) throw new Error('なろう目录章节格式已变化');
                seen.add(match[1]);
                chapters.push({id: match[1], title: link.text.trim(), volume: value.volume, url: this.bookUrl(id) + match[1] + '/'});
            }
            if (!chapters.length && value.page === 1 && (doc.querySelector('.p-novel__body') || doc.querySelector('#novel_honbun'))) {
                const title = doc.querySelector('.p-novel__title') || doc.querySelector('h1');
                return {chapters: [{id, title: title ? title.text.trim() : '短篇正文', url: this.bookUrl(id)}], complete: true, nextCursor: null};
            }
            if (!chapters.length) throw new Error('なろう目录没有可读章节');
            let next = false;
            for (const link of doc.querySelectorAll('a')) {
                const href = (link.attributes.href || '').replace(/&amp;/g, '&');
                if (href === this.bookUrl(id) + '?p=' + (value.page + 1) || href === '/' + id + '/?p=' + (value.page + 1)) next = true;
            }
            return {chapters, complete: !next,
                nextCursor: next ? JSON.stringify({id, page: value.page + 1, volume: value.volume}) : null};
        } finally { doc.dispose(); }
    }
    absolute(value) {
        if (/^https?:\/\//i.test(value || '')) return value;
        if ((value || '').startsWith('//')) return 'https:' + value;
        if ((value || '').startsWith('/')) return this.base + value;
        return '';
    }
    blocks(root, cid) {
        const blocks = [];
        let text = '', missing = false;
        const flush = () => {
            let value = text.replace(/\r/g, '').trim(); text = '';
            while (value) {
                let end = Math.min(value.length, 8192);
                if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
                blocks.push({id: cid + ':' + blocks.length, type: 'text', text: value.substring(0, end)});
                value = value.substring(end);
            }
        };
        const walk = element => {
            const name = element.localName;
            if (['rt', 'rp', 'script', 'style', 'noscript'].includes(name)) return;
            if (name === 'br') { flush(); return; }
            if (name === 'img') {
                flush();
                const attrs = element.attributes, url = this.absolute(attrs['data-src'] || attrs['data-original'] || attrs.src);
                if (url && !/placeholder|loading\.(?:gif|png)/i.test(url)) blocks.push({id: cid + ':' + blocks.length, type: 'image', url});
                else missing = true;
                return;
            }
            const paragraph = /^(p|div|section|h[1-6])$/.test(name);
            if (paragraph) flush();
            for (const node of element.nodes) {
                if (node.type === 'text') text += node.text;
                else if (node.type === 'element') walk(node.toElement());
            }
            if (paragraph) flush();
            if (blocks.length > 40000) throw new Error('章节内容过多');
        };
        walk(root); flush();
        if (!blocks.length) throw new Error('章节没有可读正文');
        return {schemaVersion: 1, blocks, complete: !missing, nextCursor: null,
            hasMissingContent: missing, notice: missing ? '部分插图地址未取得，可重试或结束保留' : ''};
    }
    async loadChapter(id, cid, cursor) {
        if (!this.validId(id) || !(cid === id || /^[0-9]{1,8}$/.test(cid)) || cursor != null) throw new Error('无效なろう章节请求');
        const url = cid === id ? this.bookUrl(id) : this.bookUrl(id) + cid + '/';
        const doc = new HtmlDocument(await this.get(url));
        try {
            this.canonical(doc, url);
            const body = doc.querySelector('.p-novel__body') || doc.querySelector('#novel_honbun');
            if (!body || !(doc.querySelector('.js-novel-text:not(.p-novel__text--preface):not(.p-novel__text--afterword)') || doc.querySelector('#novel_honbun'))) {
                throw new Error('なろう章节未返回完整正文');
            }
            return this.blocks(body, cid);
        } finally { doc.dispose(); }
    }
    categories() {
        return [{id: 'yuri_latest', title: '百合 · 最近更新'}, {id: 'yuri_popular', title: '百合 · 热门'},
            {id: 'yuri_new', title: '百合 · 新作'}, {id: 'yuri_complete', title: '百合 · 已完结长篇'},
            {id: 'yuri_running', title: '百合 · 连载中'}, {id: 'yuri_school', title: '百合 · 校园'},
            {id: 'yuri_fantasy', title: '百合 · 异世界奇幻'}, {id: 'all_latest', title: '全部 · 最近更新'}];
    }
    async discover(kind, cursor) {
        const options = {popular: {isgl: 1, order: 'weeklypoint'}, latest: {isgl: 1, order: 'new'}, new: {isgl: 1, order: 'ncodedesc'},
            'category:yuri_latest': {isgl: 1, order: 'new'}, 'category:yuri_popular': {isgl: 1, order: 'weeklypoint'},
            'category:yuri_new': {isgl: 1, order: 'ncodedesc'}, 'category:yuri_complete': {isgl: 1, type: 'er', order: 'hyoka'},
            'category:yuri_running': {isgl: 1, type: 'r', order: 'new'}, 'category:yuri_school': {isgl: 1, word: '学園', keyword: 1, order: 'new'},
            'category:yuri_fantasy': {isgl: 1, genre: 201, order: 'new'}, 'category:all_latest': {order: 'new'}};
        if (!options[kind]) throw new Error('未知なろう栏目');
        return this.list(options[kind], cursor, 'discover:' + kind);
    }
    plain(markup) {
        const doc = new HtmlDocument('<div>' + markup.replace(/<br\s*\/?>/gi, '\n') + '</div>');
        try { return doc.querySelector('div').text.trim(); } finally { doc.dispose(); }
    }
    rememberReply(id, cid, replies) {
        const key = id + ':' + cid;
        this._replies.delete(key); this._replies.set(key, replies);
        if (this._replies.size > 512) this._replies.delete(this._replies.keys().next().value);
    }
    async loadComments(id, cursor) {
        if (!this.validId(id)) throw new Error('无效なろう作品 ID');
        const value = cursor == null ? {id, i: 1, r: 1, turn: 'i'} : JSON.parse(cursor);
        if (value.id !== id || !['i', 'r'].includes(value.turn) || ![value.i, value.r].every(n =>
            n === null || Number.isSafeInteger(n) && n >= 1 && n <= 10000)) throw new Error('无效なろう评论续页');
        let nid = this._commentBooks.get(id);
        if (!nid) nid = this.rememberBook(id, await this.get(this.bookUrl(id)));
        if (!nid) throw new Error('该作品没有公开评论入口');
        for (let attempt = 0; attempt < 2; attempt++) {
            const type = value.turn, page = value[type];
            if (page === null) { value.turn = type === 'i' ? 'r' : 'i'; continue; }
            const route = type === 'i' ? 'impression' : 'novelreview';
            const url = 'https://novelcom.syosetu.com/' + route + '/list/ncode/' + nid + '/';
            const doc = new HtmlDocument(await this.get(url + '?p=' + page));
            try {
                const title = doc.querySelector('.p-novelcom-title');
                if (!title || !title.querySelector('a[href="' + this.bookUrl(id) + '"]')) throw new Error('なろう评论作品身份不匹配');
                const comments = [];
                for (const row of doc.querySelectorAll('.c-postedtext')) {
                    const body = row.querySelector('.c-postedtext__main'), info = row.querySelector('.c-postedtext__info-list');
                    const report = row.querySelector('a[href*="' + (type === 'i' ? 'kanrino=' : 'reviewid=') + '"]');
                    const match = report && (report.attributes.href || '').match(type === 'i' ? /[?&]kanrino=([0-9]+)/ : /[?&]reviewid=([0-9]+)/);
                    if (!body || !info || !match) throw new Error('なろう评论结构已变化');
                    const cid = type + ':' + match[1], authorNode = info.querySelector('a');
                    const items = info.querySelectorAll('li');
                    const author = authorNode ? authorNode.text.trim() : (items[0] ? items[0].text.replace(/^投稿者[：:]\s*/, '').trim() : '');
                    const date = info.text.match(/[0-9]{4}[年\/-][0-9]{1,2}[月\/-][0-9]{1,2}日?(?:\s+[0-9]{1,2}[時:][0-9]{1,2}分?)?/);
                    const heading = row.querySelector('.c-postedtext__title'), context = row.querySelector('.c-postedtext__target-info-episode');
                    const reply = row.querySelector('.c-postedtext__reply-main');
                    const replyAuthor = row.querySelector('.c-postedtext__reply .c-postedtext__info-list a');
                    const replyInfo = row.querySelector('.c-postedtext__reply .c-postedtext__info-list');
                    const replyDate = replyInfo && replyInfo.text.match(/[0-9]{4}[年\/-][0-9]{1,2}[月\/-][0-9]{1,2}日?(?:\s+[0-9]{1,2}[時:][0-9]{1,2}分?)?/);
                    const replies = reply ? [{id: cid + ':author', content: this.plain(reply.innerHTML), author: replyAuthor ? replyAuthor.text.trim() : '作者',
                        time: replyDate ? replyDate[0] : '', replyToAuthor: author}] : [];
                    this.rememberReply(id, cid, replies);
                    const label = type === 'r' ? '【书评】' + (heading ? heading.text.trim() : '') : '【感想' + (context ? ' · ' + context.text.trim() : '') + '】';
                    comments.push({id: cid, content: label + '\n' + this.plain(body.innerHTML), author,
                        time: date ? date[0] : '', replyCount: replies.length});
                }
                let next = false;
                for (const link of doc.querySelectorAll('.c-pager-full a')) {
                    const href = (link.attributes.href || '').replace(/&amp;/g, '&');
                    if (href === url + '?p=' + (page + 1) || href === '?p=' + (page + 1) ||
                        href === '/' + route + '/list/ncode/' + nid + '/?p=' + (page + 1)) next = true;
                }
                if (!comments.length && next) throw new Error('なろう评论为空但仍有续页');
                value[type] = next ? page + 1 : null;
                value.turn = type === 'i' ? 'r' : 'i';
                if (comments.length) return {comments, nextCursor: value.i || value.r ? JSON.stringify(value) : null};
            } finally { doc.dispose(); }
        }
        return {comments: [], nextCursor: null};
    }
    loadCommentReplies(id, commentId, cursor) {
        if (!this.validId(id) || !/^[ir]:[0-9]{1,16}$/.test(commentId) || cursor != null) throw new Error('无效评论回复请求');
        const replies = this._replies.get(id + ':' + commentId);
        if (!replies) throw new Error('评论缓存已更新，请刷新评论后重试');
        return {comments: replies, nextCursor: null};
    }
    imageHeaders() { return {Accept: 'image/*', Referer: this.base + '/'}; }
}
