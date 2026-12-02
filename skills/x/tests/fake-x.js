// fake-x.js — just enough of a logged-in x.com tab to run pageCall in Node:
// the webpack runtime (module sources, a chunk map, a chunk loader), the
// inline __INITIAL_STATE__, the ct0 cookie, X's transaction-id module, and a
// fetch that answers GraphQL by operation name.

const opSource = (name, d) =>
  `function(e,t,r){r.d(t,{A:()=>o});let o={queryId:"${d.queryId}",operationName:"${name}",operationType:"${d.type || 'query'}",metadata:{featureSwitches:[${(d.features || []).map((f) => `"${f}"`).join(',')}],fieldToggles:[${(d.fieldToggles || []).map((f) => `"${f}"`).join(',')}]}}}`;

export const OPS = {
  UserByScreenName: {
    queryId: 'qUser',
    features: ['feat_on', 'feat_off'],
    fieldToggles: ['withX'],
  },
  UserByRestId: { queryId: 'qUserId', features: ['feat_on'] },
  TweetResultByRestId: { queryId: 'qTweet', features: ['feat_on'] },
  TweetDetail: { queryId: 'qDetail', features: ['feat_on'] },
  SearchTimeline: { queryId: 'qSearch', features: ['feat_on', 'feat_off', 'feat_unknown'] },
  UserTweets: { queryId: 'qUT', features: ['feat_on'] },
  Followers: { queryId: 'qFol', features: ['feat_on'] },
  CreateTweet: { queryId: 'qCreate', type: 'mutation', features: ['feat_on'] },
  CreateNoteTweet: { queryId: 'qNote', type: 'mutation', features: ['feat_on'] },
  DeleteTweet: { queryId: 'qDel', type: 'mutation' },
  FavoriteTweet: { queryId: 'qFav', type: 'mutation' },
  UnfavoriteTweet: { queryId: 'qUnfav', type: 'mutation' },
  CreateRetweet: { queryId: 'qRt', type: 'mutation' },
  DeleteRetweet: { queryId: 'qUnrt', type: 'mutation' },
  CreateBookmark: { queryId: 'qBm', type: 'mutation' },
  DeleteBookmark: { queryId: 'qUnbm', type: 'mutation' },
};

// Operations only in lazy chunks, by chunk name.
export const LAZY = {
  'bundle.Bookmarks': { Bookmarks: { queryId: 'qBookmarks', features: ['feat_on'] } },
  'shared~bundle.QuoteTweetActivity~bundle.TweetActivity': {
    Favoriters: { queryId: 'qFavs', features: [] },
  },
  'bundle.Notifications': { NotificationsTimeline: { queryId: 'qNotif', features: [] } },
};

export function fakePage({
  routes = {},
  viewer = '1001',
  cookie = 'guest_id=v1%3A1; ct0=tok%3D%3D; lang=en',
  app = true,
  txid = true,
  initialState = true,
} = {}) {
  const calls = [];
  const loaded = [];
  const m = {};
  let n = 100;
  for (const [name, d] of Object.entries(OPS)) m[String(n++)] = opSource(name, d);
  const exportsById = {};
  if (txid) {
    m['900'] =
      'function(e,t,r){let n=1;function c(e){return async(t,r)=>{let i={...t};return e.isTrue("rweb_client_transaction_id_enabled")&&(i.headers["x-client-transaction-id"]=await a(t.host,t.path,t.method)),r(i)}}}';
    exportsById['900'] = {
      NS: (v) => v,
      kc: async function gen(host, path, method) {
        // if (e.includes("jf.x.com")) …
        return `tx:${method}:${host}${path}`;
      },
    };
  }
  const chunkNames = Object.keys(LAZY);
  const wr = (id) => exportsById[id] || {};
  wr.m = m;
  wr.u = {
    toString: () =>
      `e=>(({${chunkNames.map((c, i) => `${7000 + i}:"${c}"`).join(',')},9e3:"loader.SignupModule"})[e]||e)+"."+{}[e]+"a.js"`,
  };
  wr.e = async (id) => {
    loaded.push(id);
    const name = chunkNames[id - 7000];
    if (!name) return;
    for (const [op, d] of Object.entries(LAZY[name])) m[String(n++)] = opSource(op, d);
  };
  const window = {};
  if (app) {
    window.webpackChunk_twitter_responsive_web = {
      push: ([, , cb]) => cb(wr),
    };
  }
  const state = {
    session: { user_id: viewer, language: 'en' },
    featureSwitch: {
      defaultConfig: {
        feat_on: { value: false },
        feat_off: { value: false },
        feat_num: { value: 3 },
      },
      user: { config: { feat_on: { value: true } } },
    },
  };
  const document = {
    cookie,
    scripts: [
      { src: 'https://abs.twimg.com/responsive-web/client-web/main.js', textContent: '' },
      ...(initialState
        ? [
            {
              src: '',
              textContent: `window.__INITIAL_STATE__=${JSON.stringify(state)};window.__META_DATA__={"env":"prod"};`,
            },
          ]
        : []),
    ],
  };
  const location = { origin: 'https://x.com' };
  const fetch = async (url, init) => {
    const u = new URL(url, 'https://x.com');
    const [, , , , queryId, op] = u.pathname.split('/');
    const call = { op, queryId, method: init.method, headers: init.headers, url: String(url) };
    if (init.method === 'GET') {
      call.variables = JSON.parse(u.searchParams.get('variables'));
      call.features = u.searchParams.has('features')
        ? JSON.parse(u.searchParams.get('features'))
        : undefined;
      call.fieldToggles = u.searchParams.has('fieldToggles')
        ? JSON.parse(u.searchParams.get('fieldToggles'))
        : undefined;
    } else {
      const b = JSON.parse(init.body);
      Object.assign(call, { variables: b.variables, features: b.features, body: b });
    }
    calls.push(call);
    let route = routes[op];
    if (typeof route === 'function') route = route(call.variables, call);
    if (route === undefined) route = { status: 404, text: '' };
    if (route instanceof Error) throw route;
    const status = route.status || 200;
    const text = route.text !== undefined ? route.text : JSON.stringify(route.body ?? route);
    return new Response(status === 204 ? null : text, { status, headers: route.headers || {} });
  };
  // Runs a pageScript() expression the way Runtime.evaluate would.
  const evaluate = (script) =>
    new Function('window', 'document', 'location', 'fetch', `return ${script}`)(
      window,
      document,
      location,
      fetch
    );
  return { window, document, calls, loaded, evaluate };
}
