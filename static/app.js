const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const color = d => d <= 1 ? "#10314f" : d === 2 ? "#c2410c" : "#8e24aa";
const SENSITIVE = new Set(["porn", "sexual", "nudity", "graphic-media", "!warn", "!hide"]);
const svg = d3.select("#sky"), world = svg.append("g");
const zoom = d3.zoom().scaleExtent([0.05, 4]).on("zoom", e => world.attr("transform", e.transform));
svg.call(zoom);
let result, root, selected, dragStart;

function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

function kidsOf(d) {
  return d.children || d._children || [];
}

async function analyze(url) {
  const status = $("#status"), button = $("#form button");
  if (button.disabled) return;
  button.disabled = true;
  status.className = "busy";
  status.textContent = "Folding your planes. Long threads can take a while.";
  try {
    const data = await runAnalysis(url);
    show(data);
    status.textContent = data.stats.total_nodes === 1 ? "No replies yet." : "";
    status.className = "";
  } catch (error) {
    status.className = "error";
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function renderStats(data) {
  const s = data.stats;
  const retrieved = s.total_nodes - 1;
  const counted = retrieved + (data.missing || 0);
  $("#statsbar").hidden = false;
  $("#statsbar").innerHTML = `
    <div class="card"><b>${s.total_nodes}</b>total posts</div>
    <div class="card"><b>${s.max_depth}</b>max depth</div>
    <div class="card"><b>${s.max_breadth}</b>max breadth</div>
    <div class="card"><b>${s.structural_virality.toFixed(2)}</b>structural virality</div>
    <div class="card" title="Some replies counted by Bluesky are not returned by its API."><b>${retrieved} of ${counted}</b>replies retrieved</div>`;
}

function show(data) {
  result = data;
  document.body.classList.remove("start");
  $("header").appendChild($("#form"));
  renderStats(data);
  root = d3.hierarchy(data.tree);
  closePanel(false);
  draw();
  fit();
}

function crowded() {
  return (root.children?.length || 0) > 60;
}

function leafCount(d) {
  const kids = d.children || [];
  return kids.length ? kids.reduce((sum, child) => sum + leafCount(child), 0) : 1;
}

function placeBranch(node, start, end, radius) {
  node.x = (start + end) / 2;
  node.radius = radius;
  const kids = node.children || [];
  if (!kids.length) return;
  const total = kids.reduce((sum, child) => sum + leafCount(child), 0) || 1;
  let angle = start;
  for (const child of kids) {
    const span = (end - start) * leafCount(child) / total;
    placeBranch(child, angle, angle + span, radius + 110);
    angle += span;
  }
}

function layoutCrowded() {
  const kids = root.children || [];
  const leaves = kids.filter(d => !(d.children && d.children.length));
  const branches = kids.filter(d => d.children && d.children.length);
  let radius = 180, index = 0, lastLeaf = 135;
  while (index < leaves.length) {
    const cap = Math.max(1, Math.floor(2 * Math.PI * radius / 34));
    const ring = leaves.slice(index, index + cap);
    ring.forEach((node, i) => {
      node.x = (i + 0.5) * 2 * Math.PI / ring.length;
      node.radius = radius;
    });
    lastLeaf = radius;
    index += ring.length;
    radius += 45;
  }
  const branchRadius = lastLeaf + 80;
  const total = branches.reduce((sum, branch) => sum + leafCount(branch), 0) || 1;
  let angle = 0;
  for (const branch of branches) {
    const span = 2 * Math.PI * leafCount(branch) / total;
    placeBranch(branch, angle, angle + span, branchRadius);
    angle += span;
  }
  root.x = 0;
  root.radius = 0;
}

function position(d) {
  if (crowded()) return [d.radius * Math.cos(d.x), d.radius * Math.sin(d.x)];
  const first = Math.max(220, (root.children?.length || 0) * 40 / (2 * Math.PI));
  const r = d.depth ? first + (d.depth - 1) * 110 : 0;
  return [r * Math.cos(d.x), r * Math.sin(d.x)];
}

function draw() {
  if (crowded()) layoutCrowded();
  else d3.tree().size([2 * Math.PI, 1]).separation((a, b) => a.parent === b.parent ? 1 : 1.5)(root);
  const hot = new Set(selected ? selected.ancestors() : []);
  world.selectAll("*").remove();
  world.selectAll("path.link").data(root.links()).join("path")
    .attr("class", l => {
      const leaf = crowded() && l.target.depth === 1 && !(l.target.children && l.target.children.length);
      return "link" + (leaf ? " leaf" : "") + (hot.has(l.target) ? " hot" : "");
    })
    .attr("d", l => {
      const [a, b] = position(l.source), [c, d] = position(l.target);
      return `M${a},${b}Q${(a + c) / 2 + (d - b) * 0.15},${(b + d) / 2 - (c - a) * 0.15} ${c},${d}`;
    });
  const nodes = world.selectAll("g.plane").data(root.descendants()).join("g")
    .attr("class", d => "plane" + (d === selected ? " sel" : ""))
    .attr("transform", d => `translate(${position(d)})`)
    .attr("tabindex", 0).attr("role", "button").attr("aria-label", d => `Post by ${d.data.author}`)
    .on("click", (e, d) => { e.stopPropagation(); select(d); })
    .on("keydown", (e, d) => { if (e.key === "Enter") select(d); });
  nodes.append("circle").attr("class", "halo").attr("r", 30);
  nodes.filter(d => !d.depth).html(`<circle class="halo" r="50"/><rect x="-40" y="-27" width="80" height="54" rx="8" fill="#fff" stroke="#10314f" stroke-width="1.5"/><path d="M-37-22L0 6L37-22" fill="none" stroke="#e4572e" stroke-width="3"/>`);
  const planes = nodes.filter(d => d.depth).append("g")
    .attr("transform", d => `rotate(${d.x * 180 / Math.PI}) scale(${kidsOf(d).length ? 1.25 : 0.9})`);
  planes.append("path").attr("d", "M22 0L-16-15L-7 0Z").attr("fill", d => color(d.depth));
  planes.append("path").attr("d", "M22 0L-16 15L-7 0Z").attr("fill", d => color(d.depth)).attr("filter", "brightness(.85)");
  nodes.filter(d => d._children).append("text").attr("y", -20).text(d => `+${d._children.length}`);
}

function select(d) {
  selected = d;
  draw();
  const plane = world.select(".sel").node();
  if (plane) plane.focus({ preventScroll: true });
  renderPanel(d);
}

function closePanel(redraw = true) {
  selected = null;
  $("#details").hidden = true;
  $("#details").innerHTML = "";
  $("#map").classList.remove("panel");
  if (redraw && root) draw();
}

function avatar(person) {
  const src = safeUrl(person.avatar);
  const name = person.display_name || person.author || "?";
  if (src) return `<img class="avatar" src="${esc(src)}" alt="">`;
  return `<span class="avatar">${esc(name.slice(0, 1).toUpperCase())}</span>`;
}

function who(person) {
  const name = person.display_name || person.author || "Unknown";
  return `<div class="who">${avatar(person)}<div><b>${esc(name)}</b><div class="handle">@${esc(person.author || "unknown")}</div></div></div>`;
}

function richText(text, facets) {
  const source = String(text ?? "");
  if (!source) return "";
  const bytes = new TextEncoder().encode(source);
  const marks = (facets || []).map(facet => ({
    start: facet.index?.byteStart ?? 0,
    end: facet.index?.byteEnd ?? 0,
    feature: (facet.features || [])[0] || {}
  })).filter(mark => mark.end > mark.start).sort((a, b) => a.start - b.start);
  let html = "", cursor = 0;
  const slice = (from, to) => new TextDecoder().decode(bytes.slice(from, to));
  for (const mark of marks) {
    if (mark.start < cursor) continue;
    html += esc(slice(cursor, mark.start));
    const label = esc(slice(mark.start, mark.end));
    const type = mark.feature.$type || "";
    let href = "";
    if (type.endsWith("#link")) href = safeUrl(mark.feature.uri);
    if (type.endsWith("#mention") && mark.feature.did) href = `https://bsky.app/profile/${encodeURIComponent(mark.feature.did)}`;
    if (type.endsWith("#tag") && mark.feature.tag) href = `https://bsky.app/hashtag/${encodeURIComponent(mark.feature.tag)}`;
    html += href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${label}</a>` : label;
    cursor = mark.end;
  }
  return html + esc(slice(cursor, bytes.length));
}

function sensitive(labels) {
  return (labels || []).some(label => SENSITIVE.has(label));
}

function images(list, labels) {
  const shots = (list || []).slice(0, 4);
  if (!shots.length) return "";
  const blur = sensitive(labels);
  return `<div class="media n${shots.length}">${shots.map(image => {
    const thumb = safeUrl(image.thumb || image.fullsize);
    const full = safeUrl(image.fullsize || image.thumb);
    if (!thumb) return "";
    return `<div class="shot${blur ? " blur" : ""}"><img src="${esc(thumb)}" alt="${esc(image.alt || "")}" data-full="${esc(full)}">${blur ? `<button type="button">Sensitive content</button>` : ""}</div>`;
  }).join("")}</div>`;
}

function external(card) {
  if (!card) return "";
  const href = safeUrl(card.uri);
  const thumb = safeUrl(card.thumb);
  let domain = "";
  try { domain = href ? new URL(href).hostname : ""; } catch { domain = ""; }
  const inner = `${thumb ? `<img src="${esc(thumb)}" alt="">` : ""}<div><b>${esc(card.title || href)}</b><p>${esc(card.description || "")}</p><div class="domain">${esc(domain)}</div></div>`;
  return href ? `<a class="ext" href="${esc(href)}" target="_blank" rel="noopener">${inner}</a>` : `<div class="ext">${inner}</div>`;
}

function quote(record) {
  if (!record) return "";
  const kind = record.$type || "";
  if (kind.includes("viewNotFound") || kind.includes("viewBlocked") || kind.includes("viewDetached") || record.notFound || record.blocked) {
    return `<div class="quote"><div>Quoted post is unavailable.</div></div>`;
  }
  const author = record.author || {};
  const value = record.value || {};
  const nested = (record.embeds || [])[0];
  return `<div class="quote"><div>${who({ author: author.handle, display_name: author.displayName, avatar: author.avatar })}
    <div class="text">${richText(value.text || "", value.facets)}</div>${embedView(nested, (record.labels || []).map(label => label.val || label))}</div></div>`;
}

function embedView(embed, labels) {
  if (!embed) return "";
  const kind = embed.$type || "";
  if (kind.includes("images")) return images(embed.images, labels);
  if (kind.includes("external")) return external(embed.external);
  if (kind.includes("video")) {
    const thumb = safeUrl(embed.thumbnail);
    return `<div class="video">${thumb ? `<img src="${esc(thumb)}" alt="${esc(embed.alt || "")}">` : ""}<span class="play"><i class="fa-solid fa-play"></i></span></div>`;
  }
  if (kind.includes("recordWithMedia")) return `${embedView(embed.media, labels)}${quote(embed.record?.record)}`;
  if (kind.includes("record")) return quote(embed.record);
  return "";
}

function branchStats(d) {
  const kids = kidsOf(d);
  let total = 0, deepest = d.depth;
  const stack = [...kids];
  while (stack.length) {
    const node = stack.pop();
    total += 1;
    deepest = Math.max(deepest, node.depth);
    stack.push(...kidsOf(node));
  }
  return { direct: kids.length, total, below: deepest - d.depth };
}

function threadAnalysis() {
  const s = result.stats;
  const most = Math.max(...Object.values(s.level_distribution), 1);
  return `<div class="stats">
      <div><b>${s.total_nodes}</b>total posts</div>
      <div><b>${s.max_depth}</b>max depth</div>
      <div><b>${s.max_breadth}</b>max breadth</div>
      <div><b>${s.structural_virality.toFixed(2)}</b>structural virality</div>
    </div>
    <h2>How far replies travelled</h2>
    ${Object.entries(s.level_distribution).map(([level, n]) =>
      `<div class="bar">Level ${esc(level)}<span style="width:${60 * n / most}%"></span>${n}</div>`).join("")}
    <h2>Most active repliers</h2>
    ${s.top_users.map(u => `<p>@${esc(u.author)}: ${u.count}</p>`).join("") || "<p>No replies yet.</p>"}
    <button id="download" type="button">Download JSON</button>`;
}

function renderPanel(d) {
  const p = d.data;
  const key = String(p.id || "").split("/").pop();
  const link = `https://bsky.app/profile/${encodeURIComponent(p.author || "")}/post/${encodeURIComponent(key)}`;
  const branch = branchStats(d);
  const parentName = d.parent ? (d.parent.data.display_name || d.parent.data.author || "Unknown") : "";
  const parent = d.parent ? `<div class="parent">
    <div class="rail">${avatar(d.parent.data)}<div class="line"></div></div>
    <div class="parent-body"><div class="who"><div><b>${esc(parentName)}</b><div class="handle">@${esc(d.parent.data.author || "unknown")}</div></div></div>
      <div class="text">${richText(d.parent.data.body, d.parent.data.facets) || "(no text)"}</div></div>
  </div>` : "";
  const when = p.created_utc ? new Date(p.created_utc * 1000).toLocaleString("en-US", {
    year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit"
  }) : "";
  const analysis = d.depth === 0 ? threadAnalysis() : `<div class="stats">
      <div><b>${d.depth}</b>depth level</div>
      <div><b>${branch.direct}</b>direct replies</div>
      <div><b>${branch.total}</b>replies in branch</div>
      <div><b>${branch.below}</b>levels below</div>
    </div>
    <p><button id="overview" type="button">Thread overview</button></p>`;
  $("#details").hidden = false;
  $("#map").classList.add("panel");
  $("#details").innerHTML = `<button id="close" type="button" aria-label="Close">×</button>
    ${parent}
    ${who(p)}
    <div class="text">${richText(p.body, p.facets) || "(no text)"}</div>
    ${embedView(p.embed, p.labels)}
    <div class="when">${esc(when)}</div>
    <div class="counts">
      <span><i class="fa-regular fa-comment"></i>${p.replies ?? 0}</span>
      <span><i class="fa-solid fa-retweet"></i>${p.reposts ?? 0}</span>
      <span><i class="fa-solid fa-quote-left"></i>${p.quotes ?? 0}</span>
      <span><i class="fa-regular fa-heart"></i>${p.likes ?? 0}</span>
    </div>
    <a href="${esc(link)}" target="_blank" rel="noopener"><i class="fa-brands fa-bluesky"></i> Open on Bluesky</a>
    ${kidsOf(d).length && d.depth ? `<p><button id="toggle" type="button">${d._children ? "Show" : "Hide"} branch</button></p>` : ""}
    <div class="analysis"><h2>Analysis</h2>${analysis}</div>`;
  $("#close").onclick = () => closePanel();
  $("#toggle")?.addEventListener("click", () => {
    if (d._children) { d.children = d._children; d._children = null; }
    else { d._children = d.children; d.children = null; }
    select(d);
  });
  $("#overview")?.addEventListener("click", () => select(root));
  $("#download")?.addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }));
    a.download = "result.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $("#details").querySelectorAll(".shot").forEach(shot => {
    shot.addEventListener("click", () => {
      if (shot.classList.contains("blur")) { shot.classList.remove("blur"); shot.querySelector("button")?.remove(); return; }
      const full = shot.querySelector("img")?.dataset.full;
      if (!full) return;
      $("#lightbox").hidden = false;
      $("#lightbox img").src = full;
      $("#lightbox img").alt = shot.querySelector("img").alt;
    });
  });
  const video = $("#details").querySelector(".video");
  if (video) video.addEventListener("click", () => window.open(link, "_blank", "noopener"));
}

function fit() {
  const { width, height } = svg.node().getBoundingClientRect();
  const box = world.node().getBBox();
  const k = Math.min(1.2, 0.9 * Math.min(width / (box.width || 1), height / (box.height || 1)));
  svg.call(zoom.transform, d3.zoomIdentity.translate(width / 2, height / 2).scale(k)
    .translate(-box.x - box.width / 2, -box.y - box.height / 2));
}

$("#form").onsubmit = e => { e.preventDefault(); analyze($("#url").value.trim()); };
$("#fit").onclick = fit;
$("#lightbox").onclick = () => { $("#lightbox").hidden = true; $("#lightbox img").removeAttribute("src"); };
svg.on("pointerdown", e => { dragStart = [e.clientX, e.clientY]; });
svg.on("click", e => {
  if (dragStart && Math.hypot(e.clientX - dragStart[0], e.clientY - dragStart[1]) > 4) return;
  if (e.target.closest(".plane")) return;
  if (selected) closePanel();
});
