const API_URL = "https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread";
const MAX_EXTRA_REQUESTS = 40;

function urlToAtUri(url) {
  url = String(url || "").trim();
  if (url.startsWith("at://")) return url;
  const match = url.match(/^https?:\/\/(?:www\.)?bsky\.app\/profile\/([^/]+)\/post\/(\w+)/);
  if (!match) {
    throw new Error(
      "Not a Bluesky post link. It should look like https://bsky.app/profile/<user>/post/<id>"
    );
  }
  return `at://${match[1]}/app.bsky.feed.post/${match[2]}`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function requestThread(atUri) {
  const params = new URLSearchParams({ uri: atUri, depth: "1000", parentHeight: "0" });
  let error = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(attempt * 1000);
    try {
      const response = await fetch(`${API_URL}?${params}`);
      if (response.ok) return (await response.json()).thread;
      error = `HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`;
      if (response.status !== 429 && response.status < 500) break;
    } catch (e) {
      error = String(e.message || e);
    }
  }
  throw new Error("Could not download the thread. " + error);
}

async function addMissingReplies(thread) {
  let count = 0;
  const stack = [...(thread.replies || [])];
  while (stack.length) {
    const view = stack.pop();
    const post = view.post;
    if (!post) continue;
    if ((post.replyCount || 0) > 0 && !(view.replies || []).length) {
      if (count === MAX_EXTRA_REQUESTS) break;
      count += 1;
      try {
        view.replies = (await requestThread(post.uri)).replies || [];
      } catch (e) {
        console.warn("Skipped one branch:", e);
      }
    }
    stack.push(...(view.replies || []));
  }
  return count;
}

function getTime(post) {
  const record = post.record || {};
  for (const text of [record.createdAt, post.indexedAt]) {
    const value = Date.parse(text || "");
    if (!Number.isNaN(value)) return value / 1000;
  }
  return 0;
}

function flatten(thread) {
  const posts = [];
  let skipped = 0;
  let missing = 0;
  const stack = [[thread, null, 0]];
  while (stack.length) {
    const [view, parentId, depth] = stack.pop();
    const post = view.post;
    if (!post) {
      skipped += 1;
      continue;
    }
    const replies = view.replies || [];
    missing += Math.max(0, (post.replyCount || 0) - replies.length);
    const author = post.author || {};
    const record = post.record || {};
    posts.push({
      id: post.uri,
      parent_id: parentId,
      author: post.author.handle,
      display_name: author.displayName || "",
      avatar: author.avatar || "",
      body: (post.record || {}).text || "",
      likes: post.likeCount || 0,
      replies: post.replyCount || 0,
      reposts: post.repostCount || 0,
      quotes: post.quoteCount || 0,
      facets: record.facets || [],
      embed: post.embed,
      labels: (post.labels || []).map(label => label.val).filter(Boolean),
      created_utc: getTime(post),
      depth,
    });
    for (let i = replies.length - 1; i >= 0; i--) {
      stack.push([replies[i], post.uri, depth + 1]);
    }
  }
  if (!posts.length) throw new Error("This post is deleted or blocked");
  return { posts, skipped, missing };
}

function cleanPosts(posts) {
  const cleaned = [];
  const seen = new Set();
  for (const post of posts) {
    if (seen.has(post.id)) continue;
    if (post.parent_id !== null && !seen.has(post.parent_id)) continue;
    seen.add(post.id);
    cleaned.push(post);
  }
  return cleaned;
}

function buildTree(posts) {
  const nodes = {};
  let root = null;
  for (const post of posts) {
    const node = {
      id: post.id,
      author: post.author,
      display_name: post.display_name || "",
      avatar: post.avatar || "",
      body: post.body,
      likes: post.likes,
      replies: post.replies || 0,
      reposts: post.reposts || 0,
      quotes: post.quotes || 0,
      facets: post.facets || [],
      embed: post.embed,
      labels: post.labels || [],
      depth: post.depth,
      created_utc: post.created_utc,
      children: [],
    };
    nodes[post.id] = node;
    if (post.parent_id === null) root = node;
    else nodes[post.parent_id].children.push(node);
  }
  for (const node of Object.values(nodes)) {
    node.children.sort((a, b) => a.created_utc - b.created_utc);
  }
  return root;
}

function walkTree(root) {
  const result = [];
  const queue = [[root, 0]];
  while (queue.length) {
    const [node, depth] = queue.shift();
    result.push([node, depth]);
    for (const child of node.children) queue.push([child, depth + 1]);
  }
  return result;
}

function average(numbers) {
  if (!numbers.length) return 0;
  return numbers.reduce((sum, n) => sum + n, 0) / numbers.length;
}

function structuralVirality(nodes) {
  const total = nodes.length;
  if (total < 2) return 0;
  const sizes = {};
  let distance = 0;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i][0];
    let size = 1;
    for (const child of node.children) size += sizes[child.id];
    sizes[node.id] = size;
    distance += size * (total - size);
  }
  return distance / (total * (total - 1) / 2);
}

function analyzeTree(root) {
  const nodes = walkTree(root);
  const levels = {};
  for (const [, depth] of nodes) levels[depth] = (levels[depth] || 0) + 1;
  const replyDepths = nodes.filter(([, depth]) => depth > 0).map(([, depth]) => depth);
  const leafDepths = nodes.filter(([node]) => !node.children.length).map(([, depth]) => depth);
  const authors = {};
  for (const [node, depth] of nodes) {
    if (depth > 0) authors[node.author] = (authors[node.author] || 0) + 1;
  }
  const ranking = Object.entries(authors).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const levelValues = Object.values(levels);
  return {
    total_nodes: nodes.length,
    max_depth: Math.max(...Object.keys(levels).map(Number)),
    max_breadth: Math.max(...levelValues),
    level_distribution: levels,
    leaf_count: leafDepths.length,
    avg_depth: average(replyDepths),
    avg_leaf_path_length: average(leafDepths),
    structural_virality: structuralVirality(nodes),
    top_users: ranking.slice(0, 10).map(([author, count]) => ({ author, count })),
  };
}

async function runAnalysis(url) {
  urlToAtUri(url);
  const thread = await requestThread(urlToAtUri(url));
  const extra_requests = await addMissingReplies(thread);
  const flat = flatten(thread);
  const tree = buildTree(cleanPosts(flat.posts));
  return {
    url,
    skipped: flat.skipped,
    missing: flat.missing,
    extra_requests,
    stats: analyzeTree(tree),
    tree,
  };
}
