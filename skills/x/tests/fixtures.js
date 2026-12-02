// fixtures.js — GraphQL answers in the shapes X's web client gets (captured
// 2026-12-02), with made-up accounts and posts.

export const VIEWER = '1001';

export function user(id, handle, name, extra = {}) {
  return {
    __typename: 'User',
    rest_id: id,
    is_blue_verified: false,
    core: { created_at: 'Fri Jun 06 12:12:22 +0000 2025', name, screen_name: handle },
    profile_bio: { description: `${name} writes about engines` },
    location: { location: 'London' },
    privacy: { protected: false },
    relationship_counts: { followers: 1234, following: 56 },
    tweet_counts: { tweets: 789, media_tweets: 3 },
    relationship_perspectives: { following: false, followed_by: false },
    website: { url: 'https://t.co/abc' },
    avatar: { image_url: `https://pbs.twimg.com/profile_images/${id}_normal.jpg` },
    ...extra,
  };
}

export const ADA = user(VIEWER, 'ada', 'Ada Lovelace', { is_blue_verified: true });
export const CHARLES = user('2002', 'babbage', 'Charles Babbage');
export const GRACE = user('3003', 'grace', 'Grace Hopper');

export function tweet(id, author, text, extra = {}) {
  const { legacy, ...rest } = extra;
  return {
    __typename: 'Tweet',
    rest_id: id,
    core: { user_results: { result: author } },
    views: { count: '4321', state: 'EnabledWithCount' },
    legacy: {
      id_str: id,
      full_text: text,
      created_at: 'Mon Nov 30 17:05:42 +0000 2026',
      conversation_id_str: id,
      display_text_range: [0, Array.from(text).length],
      entities: { urls: [], user_mentions: [] },
      lang: 'en',
      reply_count: 1,
      retweet_count: 2,
      favorite_count: 3,
      quote_count: 0,
      bookmark_count: 0,
      favorited: false,
      retweeted: false,
      bookmarked: false,
      user_id_str: author.rest_id,
      ...(legacy || {}),
    },
    ...rest,
  };
}

export const entryTweet = (t, entryId = `tweet-${t.rest_id}`) => ({
  entryId,
  content: {
    __typename: 'TimelineTimelineItem',
    entryType: 'TimelineTimelineItem',
    itemContent: {
      __typename: 'TimelineTweet',
      itemType: 'TimelineTweet',
      tweet_results: { result: t },
    },
  },
});

export const entryUser = (u) => ({
  entryId: `user-${u.rest_id}`,
  content: {
    __typename: 'TimelineTimelineItem',
    entryType: 'TimelineTimelineItem',
    itemContent: { __typename: 'TimelineUser', user_results: { result: u } },
  },
});

export const cursor = (type, value) => ({
  entryId: `cursor-${type.toLowerCase()}-${value}`,
  content: {
    __typename: 'TimelineTimelineCursor',
    entryType: 'TimelineTimelineCursor',
    cursorType: type,
    value,
  },
});

export const conversation = (id, tweets) => ({
  entryId: `conversationthread-${id}`,
  content: {
    __typename: 'TimelineTimelineModule',
    entryType: 'TimelineTimelineModule',
    displayType: 'VerticalConversation',
    items: tweets.map((t) => ({
      entryId: `conversationthread-${id}-tweet-${t.rest_id}`,
      item: {
        itemContent: { __typename: 'TimelineTweet', tweet_results: { result: t } },
      },
    })),
  },
});

export const addEntries = (entries) => ({ type: 'TimelineAddEntries', entries });

// A search answer: data.search_by_raw_query.search_timeline.timeline.instructions
export const searchPage = (entries) => ({
  data: {
    search_by_raw_query: {
      search_timeline: { timeline: { instructions: [addEntries(entries)] } },
    },
  },
});

export const userAnswer = (u) => ({ data: { user: { result: u } } });
export const tweetAnswer = (t) => ({ data: { tweetResult: t ? { result: t } : {} } });

export const POSTS = Array.from({ length: 5 }, (_, i) =>
  tweet(String(5000 + i), i % 2 ? CHARLES : GRACE, `post number ${i}`)
);
