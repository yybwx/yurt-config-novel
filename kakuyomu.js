class KakuyomuNovelSource extends NovelSource {
    name = 'カクヨム（日文）';
    key = 'kakuyomu';
    version = '1.0.1';
    url = 'https://raw.githubusercontent.com/yybwx/yurt-config-novel/main/kakuyomu.js';
    capabilities = ['discover', 'categories', 'comments', 'commentReplies', 'bookMetadata'];
    base = 'https://kakuyomu.jp';
    genres = {
        FANTASY: '異世界ファンタジー', ACTION: '現代ファンタジー', SF: 'SF',
        LOVE_STORY: '恋愛', ROMANCE: 'ラブコメ', DRAMA: '現代ドラマ',
        HORROR: 'ホラー', MYSTERY: 'ミステリー', NONFICTION: 'エッセイ・ノンフィクション',
        HISTORY: '歴史・時代・伝奇', CRITICISM: '創作論・評論', OTHERS: '詩・童話・その他',
    };
    _replies = new Map();

    validId(id) { return typeof id === 'string' && /^[0-9]{10,24}$/.test(id); }
    bookUrl(id) { return this.base + '/works/' + id; }
    encode(value) {
        return Array.from(new Uint8Array(Convert.encodeUtf8(value)))
            .map(b => '%' + b.toString(16).padStart(2, '0').toUpperCase()).join('');
    }
    async html(url) {
        const response = await Network.fetchBytes('GET', url,
            {Accept: 'text/html', Referer: this.base + '/', 'http_client': 'dart:io'}, null);
        if (response.status !== 200) throw new Error('HTTP ' + response.status + '：カクヨム请求失败 ' + url);
        if (response.body.length > 4 * 1024 * 1024) throw new Error('カクヨム页面过大');
        const markup = Convert.decodeUtf8(response.body);
        if (/Just a moment|cf-chl-|Sorry, you have been blocked/.test(markup)) {
            throw new Error('カクヨム访问受限，请在原站确认 ' + url);
        }
        return markup;
    }
    state(markup) {
        const doc = new HtmlDocument(markup);
        try {
            const node = doc.querySelector('#__NEXT_DATA__');
            if (!node) throw new Error('カクヨム页面数据结构已变化');
            const value = JSON.parse(node.text);
            const state = value.props && value.props.pageProps && value.props.pageProps.__APOLLO_STATE__;
            if (!state || !state.ROOT_QUERY) throw new Error('カクヨム未返回作品数据');
            return state;
        } finally { doc.dispose(); }
    }
    ref(state, value) {
        const result = value && value.__ref ? state[value.__ref] : value;
        if (!result || typeof result !== 'object') throw new Error('カクヨム页面数据不完整');
        return result;
    }
    work(state, id) {
        const work = state['Work:' + id];
        if (!work || work.id !== id || !work.title) throw new Error('カクヨム作品身份不匹配');
        return work;
    }
    book(state, work, includeMetadata = false) {
        if (!this.validId(work.id) || !work.title) throw new Error('カクヨム书籍格式已变化');
        const author = work.author ? this.ref(state, work.author) : {};
        const paid = !!work.kakuyomuNextWork;
        const annotation = paid ? this.ref(state, work.kakuyomuNextWork).annotationMessage || '' : '';
        const tags = Array.isArray(work.tagLabels)
            ? [...new Set(work.tagLabels.filter(tag => typeof tag === 'string').map(tag => tag.trim().replace(/\s+/g, ' ')).filter(Boolean))] : [];
        const book = {id: work.id, title: work.title, author: work.alternateAuthorName || author.activityName || author.name || '',
            cover: work.adminCoverImageUrl || work.promotionalImageUrl || '',
            description: (paid ? '【付费/试读作品】' + annotation + '；未公开章节无法读取或完整下载。\n' : '') +
                (work.introduction || work.catchphrase || '') +
                (tags.length ? '\n标签：' + tags.join('、') : ''),
            status: (paid ? '付费/试读 · ' : '') + (work.serialStatus === 'COMPLETED' ? '已完结' : work.serialStatus === 'RUNNING' ? '连载中' : ''),
            updated: work.lastEpisodePublishedAt || '', url: this.bookUrl(work.id)};
        if (!includeMetadata) return book;
        const published = Date.parse(work.publishedAt);
        // The work detail page displays its publication day in Japan time.
        const publishedDay = Number.isFinite(published)
            ? new Date(published + 9 * 60 * 60 * 1000).toISOString().slice(0, 10) : '';
        return {...book, metadata: {tags, category: this.genres[work.genre] || '', published: publishedDay,
            wordCount: Number.isSafeInteger(work.totalCharacterCount) && work.totalCharacterCount >= 0
                ? String(work.totalCharacterCount) : ''}};
    }
    cursor(cursor, scope) {
        if (cursor == null) return 1;
        const value = JSON.parse(cursor);
        if (value.scope !== scope || !Number.isSafeInteger(value.page) || value.page < 2 || value.page > 10000) {
            throw new Error('无效列表续页');
        }
        return value.page;
    }
    next(scope, page, hasNext) { return hasNext ? JSON.stringify({scope, page: page + 1}) : null; }

    async search(keyword, cursor) {
        const original = keyword.trim();
        if (!original) throw new Error('请输入书名、标签或カクヨム原书网址');
        const direct = original.match(/^https:\/\/kakuyomu\.jp\/works\/([0-9]{10,24})(?:\/episodes\/[0-9]{10,24})?\/?(?:[?#].*)?$/);
        if (direct) {
            if (cursor != null) throw new Error('网址定位只有一页');
            return {books: [await this.loadNovelInfo(direct[1])], nextCursor: null};
        }
        if (['百合', 'gl', 'yuri', 'ガールズラブ'].includes(original.toLowerCase())) {
            return this.tag(original === 'ガールズラブ' ? original : '百合', 'last_episode_published_at', cursor, 'search:' + original);
        }
        const scope = 'search:' + original, page = this.cursor(cursor, scope);
        const q = original;
        const state = this.state(await this.html(this.base + '/search?q=' + this.encode(q) + '&page=' + page));
        const root = state.ROOT_QUERY;
        const keys = Object.keys(root).filter(key => key.startsWith('searchWorks('));
        if (keys.length !== 1) throw new Error('カクヨム搜索结果结构已变化');
        const args = JSON.parse(keys[0].substring('searchWorks('.length, keys[0].length - 1));
        const connection = root[keys[0]];
        if (args.query !== q || args.offset !== (page - 1) * 20 || !Array.isArray(connection.nodes) || !connection.pageInfo) {
            throw new Error('カクヨム搜索结果身份不匹配');
        }
        const books = connection.nodes.map(node => this.book(state, this.ref(state, node)));
        if (!books.length && connection.pageInfo.hasNextPage) throw new Error('カクヨム搜索结果为空但仍有续页');
        return {books, nextCursor: this.next(scope, page, connection.pageInfo.hasNextPage),
            notice: '日文原文源；支持百合标签和原书网址，书名或作者按输入原样检索。'};
    }
    async loadNovelInfo(id) {
        if (!this.validId(id)) throw new Error('无效カクヨム作品 ID');
        const state = this.state(await this.html(this.bookUrl(id)));
        return this.book(state, this.work(state, id), true);
    }
    async loadCatalog(id, cursor) {
        if (!this.validId(id) || cursor != null) throw new Error('无效カクヨム目录请求');
        const state = this.state(await this.html(this.bookUrl(id))), work = this.work(state, id);
        if (!Array.isArray(work.tableOfContentsV2)) throw new Error('カクヨム目录结构已变化');
        const chapters = [], seen = new Set();
        for (const reference of work.tableOfContentsV2) {
            const group = this.ref(state, reference);
            const volume = group.chapter ? this.ref(state, group.chapter).title || '' : '';
            if (!Array.isArray(group.episodeUnions)) throw new Error('カクヨム目录分组不完整');
            for (const reference of group.episodeUnions) {
                const episode = this.ref(state, reference);
                if (!this.validId(episode.id) || !episode.title || seen.has(episode.id) ||
                    !['Episode', 'EmptyEpisode'].includes(episode.__typename)) throw new Error('カクヨム目录章节格式已变化');
                seen.add(episode.id);
                chapters.push({id: episode.id, title: (episode.__typename === 'EmptyEpisode' ? '【付费/未公开】' : '') + episode.title,
                    volume, url: this.bookUrl(id) + '/episodes/' + episode.id});
            }
        }
        if (!chapters.length || chapters.length !== work.publicEpisodeCount || chapters.length > 50000) {
            throw new Error('カクヨム目录未获取完整');
        }
        return {chapters, nextCursor: null, complete: true};
    }
    absolute(value) {
        if (/^https?:\/\//i.test(value || '')) return value;
        if ((value || '').startsWith('//')) return 'https:' + value;
        if ((value || '').startsWith('/')) return this.base + value;
        return '';
    }
    // Read inert HTML only; ruby annotations must not be duplicated in machine translation.
    blocks(root, cid) {
        const blocks = [], skipped = ['rt', 'rp', 'script', 'style', 'noscript'];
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
            if (skipped.includes(name)) return;
            if (name === 'br') { flush(); return; }
            if (name === 'img') {
                flush();
                const attrs = element.attributes;
                const url = this.absolute(attrs['data-src'] || attrs['data-original'] || attrs.src);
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
        if (!this.validId(id) || !this.validId(cid) || cursor != null) throw new Error('无效カクヨム章节请求');
        const url = this.bookUrl(id) + '/episodes/' + cid, doc = new HtmlDocument(await this.html(url));
        try {
            const canonical = doc.querySelector('link[rel="canonical"]');
            if (!canonical || canonical.attributes.href !== url) throw new Error('カクヨム章节身份不匹配');
            const body = doc.querySelector('.widget-episodeBody');
            if (!body) throw new Error('该话需要付费、登录或未公开，无法取得完整正文：' + url);
            return this.blocks(body, cid);
        } finally { doc.dispose(); }
    }
    async tag(label, order, cursor, scope) {
        const page = this.cursor(cursor, scope);
        const doc = new HtmlDocument(await this.html(this.base + '/tags/' + this.encode(label) + '?order=' + order + '&page=' + page));
        try {
            const title = doc.querySelector('title');
            if (!title || !title.text.includes('【' + label + '】')) throw new Error('カクヨム标签页面身份不匹配');
            const books = [], seen = new Set();
            for (const card of doc.querySelectorAll('.widget-work')) {
                const link = card.querySelector('.widget-workCard-title a') || card.querySelector('a.widget-workCard-title');
                if (!link) continue;
                const match = (link.attributes.href || '').match(/^\/works\/([0-9]{10,24})$/);
                if (!match || seen.has(match[1])) continue;
                seen.add(match[1]);
                const author = card.querySelector('.widget-workCard-authorLabel');
                const intro = card.querySelector('.widget-workCard-introduction');
                books.push({id: match[1], title: link.text.trim(), author: author ? author.text.trim() : '',
                    description: intro ? intro.text.trim() : '', url: this.bookUrl(match[1])});
            }
            let hasNext = false;
            for (const link of doc.querySelectorAll('a')) {
                const href = (link.attributes.href || '').replace(/&amp;/g, '&');
                if (/^次へ$/.test(link.text.trim()) && href.startsWith('/tags/' + this.encode(label)) &&
                    new RegExp('[?&]page=' + (page + 1) + '(?:&|$)').test(href)) hasNext = true;
            }
            if (!books.length && (hasNext || !doc.querySelector('.widget-media-workList'))) throw new Error('カクヨム标签列表结构已变化');
            return {books, nextCursor: this.next(scope, page, hasNext), notice: '日文原文；发现默认浏览百合标签，付费作品以详情和章节提示为准。'};
        } finally { doc.dispose(); }
    }
    categories() {
        return [{id: 'yuri_latest', title: '百合 · 最近更新'}, {id: 'yuri_popular', title: '百合 · 热门'},
            {id: 'yuri_new', title: '百合 · 新作'}, {id: 'girlslove', title: '百合 · ガールズラブ标签'},
            {id: 'gl', title: '百合 · GL标签'}, {id: 'school', title: '校园 · 学園'}, {id: 'fantasy', title: '异世界 · 異世界'}];
    }
    async discover(kind, cursor) {
        const options = {popular: ['百合', ''], latest: ['百合', 'last_episode_published_at'], new: ['百合', 'published_at'],
            'category:yuri_latest': ['百合', 'last_episode_published_at'], 'category:yuri_popular': ['百合', ''],
            'category:yuri_new': ['百合', 'published_at'], 'category:girlslove': ['ガールズラブ', 'last_episode_published_at'],
            'category:gl': ['GL', 'last_episode_published_at'], 'category:school': ['学園', 'last_episode_published_at'],
            'category:fantasy': ['異世界', 'last_episode_published_at']};
        if (!options[kind]) throw new Error('未知カクヨム栏目');
        return this.tag(options[kind][0], options[kind][1], cursor, 'discover:' + kind);
    }
    rememberReply(id, cid, replies) {
        const key = id + ':' + cid;
        this._replies.delete(key); this._replies.set(key, replies);
        if (this._replies.size > 512) this._replies.delete(this._replies.keys().next().value);
    }
    async loadComments(id, cursor) {
        if (!this.validId(id)) throw new Error('无效カクヨム作品 ID');
        const value = cursor == null ? {id, c: 1, r: 1, turn: 'c'} : JSON.parse(cursor);
        if (value.id !== id || !['c', 'r'].includes(value.turn) || ![value.c, value.r].every(n =>
            n === null || Number.isSafeInteger(n) && n >= 1 && n <= 10000)) throw new Error('无效评论续页');
        for (let attempt = 0; attempt < 2; attempt++) {
            const type = value.turn, page = value[type];
            if (page === null) { value.turn = type === 'c' ? 'r' : 'c'; continue; }
            const route = type === 'c' ? '/comments' : '/reviews';
            const state = this.state(await this.html(this.bookUrl(id) + route + '?page=' + page));
            const work = this.work(state, id), prefix = type === 'c' ? 'episodeComments(' : 'textualWorkReviews(';
            const keys = Object.keys(work).filter(key => key.startsWith(prefix));
            if (keys.length !== 1) throw new Error('カクヨム评论结构已变化');
            const connection = work[keys[0]], args = JSON.parse(keys[0].substring(prefix.length, keys[0].length - 1));
            const size = type === 'c' ? 100 : 20;
            if (args.offset !== (page - 1) * size || !Array.isArray(connection.nodes) || !connection.pageInfo) throw new Error('カクヨム评论分页身份不匹配');
            const writer = work.author ? this.ref(state, work.author) : {};
            const comments = connection.nodes.map(reference => {
                const row = this.ref(state, reference), author = this.ref(state, row.author || row.reviewerUser);
                if (!this.validId(row.id) || typeof row.body !== 'string') throw new Error('カクヨム评论格式已变化');
                const cid = type + ':' + row.id;
                let label = '【书评】' + (row.title || '');
                if (type === 'c') {
                    const episode = this.ref(state, row.episodeUnion);
                    label = '【' + (episode.title || '章节评论') + '】';
                }
                const replies = row.replyBody ? [{id: cid + ':author', content: row.replyBody,
                    author: writer.activityName || writer.name || '作者', time: row.replyCreatedAt || '',
                    replyToAuthor: author.activityName || author.name || ''}] : [];
                this.rememberReply(id, cid, replies);
                return {id: cid, content: label + '\n' + row.body, author: author.activityName || author.name || '',
                    time: row.createdAt || row.textualCreatedAt || '', replyCount: replies.length};
            });
            value[type] = connection.pageInfo.hasNextPage ? page + 1 : null;
            value.turn = type === 'c' ? 'r' : 'c';
            if (!comments.length && connection.pageInfo.hasNextPage) throw new Error('カクヨム评论为空但仍有续页');
            if (comments.length) return {comments, nextCursor: value.c || value.r ? JSON.stringify(value) : null};
        }
        return {comments: [], nextCursor: null};
    }
    loadCommentReplies(id, commentId, cursor) {
        if (!this.validId(id) || !/^[cr]:[0-9]{10,24}$/.test(commentId) || cursor != null) throw new Error('无效评论回复请求');
        const replies = this._replies.get(id + ':' + commentId);
        if (!replies) throw new Error('评论缓存已更新，请刷新评论后重试');
        return {comments: replies, nextCursor: null};
    }
    imageHeaders() { return {Accept: 'image/*', Referer: this.base + '/'}; }
}
