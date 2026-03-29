const express = require('express');
const path = require('path');

const app = express();
const PORT = 3456;

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const XHS_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'Cache-Control': 'no-cache',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
};

function normalizeXhsUrl(input) {
  input = input.trim();
  const urlInText = input.match(/https?:\/\/[^\s]+/);
  if (urlInText) input = urlInText[0];
  const shortLinkMatch = input.match(/xhslink\.com\/[\w\/]+/);
  if (shortLinkMatch) return `https://${shortLinkMatch[0]}`;
  const exploreMatch = input.match(/xiaohongshu\.com\/(?:explore|discovery\/item)\/([a-f0-9]+)/);
  if (exploreMatch) return `https://www.xiaohongshu.com/explore/${exploreMatch[1]}`;
  const noteMatch = input.match(/([a-f0-9]{24})/);
  if (noteMatch) return `https://www.xiaohongshu.com/explore/${noteMatch[1]}`;
  if (input.startsWith('http')) return input;
  return null;
}

function extractInitialState(html) {
  const patterns = [
    /window\.__INITIAL_STATE__\s*=\s*({.+?})\s*<\/script>/s,
    /window\.__INITIAL_STATE__\s*=\s*(.+?)\s*;?\s*<\/script>/s,
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) {
      try {
        const cleaned = match[1]
          .replace(/undefined/g, 'null')
          .replace(/new Date\([^)]*\)/g, 'null');
        return JSON.parse(cleaned);
      } catch (e) {
        console.error('JSON parse failed:', e.message);
      }
    }
  }
  return null;
}

function extractFromMeta(html) {
  const result = { title: '', description: '', images: [] };
  const titleMatch = html.match(/<meta\s+(?:name|property)="og:title"\s+content="([^"]*)"/) ||
                     html.match(/<title>([^<]*)<\/title>/);
  if (titleMatch) result.title = titleMatch[1];
  const descMatch = html.match(/<meta\s+(?:name|property)="(?:og:)?description"\s+content="([^"]*)"/);
  if (descMatch) result.description = descMatch[1];
  const imgMatches = html.matchAll(/<meta\s+(?:name|property)="og:image"\s+content="([^"]*)"/g);
  for (const m of imgMatches) result.images.push(m[1]);
  return result;
}

function parseNoteData(state) {
  try {
    const noteMap = state?.note?.noteDetailMap || {};
    const firstId = state?.note?.firstNoteId || Object.keys(noteMap)[0];
    if (!firstId || !noteMap[firstId]) return null;
    const noteData = noteMap[firstId].note;
    const rawDesc = noteData.desc || '';
    const cleanDesc = rawDesc
      .replace(/#[^\[#\n]+\[话题\]#\s*/g, '')
      .replace(/#[^\s#]+#?\s*/g, '')
      .replace(/\[话题\]/g, '')
      .trim();

    const result = {
      id: firstId,
      title: noteData.title || '',
      description: cleanDesc,
      descriptionRaw: rawDesc,
      type: noteData.type || 'normal',
      images: [],
      video: null,
      tags: [],
      location: null,
      user: null,
    };
    if (noteData.imageList) {
      result.images = noteData.imageList.map(img => ({
        url: img.urlDefault || img.url || img.originalUrl || '',
        width: img.width,
        height: img.height,
      }));
    }
    if (noteData.video) {
      const media = noteData.video.media || {};
      const streams = media.stream || {};
      const h264 = streams.h264 || streams.h265 || [];
      result.video = {
        url: h264[0]?.masterUrl || h264[0]?.backupUrls?.[0] || '',
        duration: media.duration || 0,
      };
    }
    if (noteData.tagList) {
      result.tags = noteData.tagList.map(t => t.name);
    }
    if (noteData.ipLocation) {
      result.location = noteData.ipLocation;
    }
    if (noteData.user) {
      result.user = { nickname: noteData.user.nickname || '', avatar: noteData.user.avatar || '' };
    }
    return result;
  } catch (e) {
    console.error('Parse note data error:', e.message);
    return null;
  }
}

app.post('/api/extract', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: '请提供小红书链接' });

  const normalizedUrl = normalizeXhsUrl(url);
  if (!normalizedUrl) return res.status(400).json({ error: '无法识别的链接格式' });

  console.log(`[Extract] Fetching: ${normalizedUrl}`);

  try {
    const response = await fetch(normalizedUrl, {
      headers: XHS_HEADERS,
      redirect: 'follow',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    const state = extractInitialState(html);
    if (state) {
      const noteData = parseNoteData(state);
      if (noteData) {
        console.log(`[Extract] Success: "${noteData.title}"`);
        return res.json({ success: true, data: noteData, source: 'initial_state' });
      }
    }
    const metaData = extractFromMeta(html);
    if (metaData.title || metaData.description) {
      console.log(`[Extract] Fallback to meta tags: "${metaData.title}"`);
      return res.json({
        success: true,
        data: {
          title: metaData.title,
          description: metaData.description,
          images: metaData.images.map(url => ({ url })),
          type: 'normal',
          tags: [],
        },
        source: 'meta_tags',
      });
    }
    return res.status(422).json({
      error: '无法提取内容，可能需要登录或该笔记不公开。请尝试手动粘贴文字内容。',
      hint: 'manual_input',
    });
  } catch (err) {
    console.error(`[Extract] Error: ${err.message}`);
    return res.status(500).json({
      error: `请求失败: ${err.message}`,
      hint: 'manual_input',
    });
  }
});

app.post('/api/geocode', async (req, res) => {
  const { query, city, amapKey } = req.body;
  if (!query) return res.status(400).json({ error: '请提供地点名称' });
  if (!amapKey) return res.status(400).json({ error: '请先设置高德地图 API Key' });

  const cityParam = city || '';

  // Strategy 1: POI search (best for landmarks, shops, attractions)
  const poiUrl = `https://restapi.amap.com/v3/place/text?keywords=${encodeURIComponent(query)}&city=${encodeURIComponent(cityParam)}&citylimit=true&key=${amapKey}&output=JSON&offset=10&extensions=all`;

  try {
    const poiRes = await fetch(poiUrl);
    if (poiRes.ok) {
      const poiData = await poiRes.json();
      if (poiData.status === '1' && poiData.pois?.length) {
        const results = poiData.pois.map(p => {
          const [lon, lat] = p.location.split(',').map(Number);
          const category = (p.type || '').split(';')[0];
          const photos = (p.photos || []).map(ph => ph.url).filter(Boolean).slice(0, 6);
          const biz = p.biz_ext || {};
          return {
            name: p.name, address: p.address || '', category, lat, lon,
            tel: p.tel || '', rating: biz.rating || '', cost: biz.cost || '',
            openTime: biz.open_time || '', photos,
            pname: p.pname || '', cityname: p.cityname || '', adname: p.adname || '',
          };
        });
        console.log(`[Geocode/POI] "${query}" -> ${results[0].name} (${results[0].lat},${results[0].lon})`);
        return res.json(results);
      }
    }
  } catch (e) {
    console.error(`[Geocode/POI] Error for "${query}":`, e.message);
  }

  // Strategy 2: Geocoding with city prepended for better accuracy
  const fullAddress = cityParam ? `${cityParam}${query}` : query;
  const geoUrl = `https://restapi.amap.com/v3/geocode/geo?address=${encodeURIComponent(fullAddress)}&city=${encodeURIComponent(cityParam)}&key=${amapKey}&output=JSON`;

  try {
    const response = await fetch(geoUrl);
    if (!response.ok) {
      console.error(`[Geocode/Geo] Amap HTTP ${response.status} for "${query}"`);
      return res.json([]);
    }
    const data = await response.json();
    if (data.status !== '1' || !data.geocodes?.length) {
      console.log(`[Geocode/Geo] No results for "${query}" in ${cityParam || 'any city'}`);
      return res.json([]);
    }
    const results = data.geocodes.map(g => {
      const [lon, lat] = g.location.split(',').map(Number);
      return { name: g.formatted_address, address: g.formatted_address || '', category: '', lat, lon };
    });
    console.log(`[Geocode/Geo] "${query}" -> ${results[0].name}`);
    res.json(results);
  } catch (err) {
    console.error(`[Geocode/Geo] Error for "${query}":`, err.message);
    res.json([]);
  }
});

// ─── JSON Repair ───
function repairJson(raw) {
  let s = raw.trim();
  if (s.startsWith('```')) {
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  }
  const arrMatch = s.match(/\[[\s\S]*\]/);
  if (!arrMatch) return null;
  s = arrMatch[0];

  try { return JSON.parse(s); } catch (_) { /* try repairs */ }

  // Fix: missing { before "name" — e.g.  },"name":"foo" → },{"name":"foo"
  let repaired = s.replace(/,\s*"name"\s*:/g, ',{"name":');
  // Fix: trailing commas before ] 
  repaired = repaired.replace(/,\s*\]/g, ']');
  // Fix: missing closing } before ,{ or before ]
  repaired = repaired.replace(/([^}\]])(\s*,\s*\{)/g, '$1}$2');
  repaired = repaired.replace(/([^}\]])(\s*\])/g, '$1}$2');

  try { return JSON.parse(repaired); } catch (_) { /* try char-level */ }

  // Char-level: extract valid objects one by one
  const objects = [];
  const objRegex = /\{[^{}]*\}/g;
  let m;
  while ((m = objRegex.exec(s)) !== null) {
    try { objects.push(JSON.parse(m[0])); } catch (_) { /* skip */ }
  }
  return objects.length ? objects : null;
}

// ─── AI Parsing via Qwen VL ───
const MAX_IMAGES = 20;

app.post('/api/parse-ai', async (req, res) => {
  const { text, imageUrls, aiKey } = req.body;
  if (!aiKey) return res.status(400).json({ error: '请先配置 AI API Key' });
  if (!text && (!imageUrls || !imageUrls.length)) {
    return res.status(400).json({ error: '没有可分析的内容' });
  }

  const prompt = `你是旅行攻略地点提取专家。请从以下旅行攻略（文字和图片）中提取所有值得标注在地图上的具体地点。

最重要——天数必须正确：
- 先从标题或正文中识别总天数（如"4天3晚"→必须分成4天，"三日游"→3天，"Day1~Day5"→5天）
- 确保输出中 day 的最大值等于攻略声明的总天数。例如标题写"4天3晚"，输出的 day 必须覆盖 1、2、3、4
- 如果图片中有分天标注（如不同图片标注了 Day1/Day2/Day3/Day4），严格按图片内容分天
- 不要把多天的地点合并到同一天！宁可多分天也不要少分天

提取规则：
1. 提取景点、餐厅、咖啡店、酒店、商场、街道/街区、港口/码头、教堂、公园、大学等具体可定位的地点
2. 不要提取城市名本身（如"香港"、"澳门"不单独作为地点）
3. 不要提取交通方式（如"高铁"、"公交"）、菜名、证件等非地点信息
4. 按游览顺序排列
5. 根据上下文判断每个地点所在的城市
6. 如果提到具体时间，填写 HH:MM 格式；否则 time 留空字符串
7. note 里简要写在该地点做什么（10字以内）

只返回 JSON 数组，不要任何其他文字、解释或 markdown 格式：
[{"name":"具体地点名","city":"所在城市","day":1,"time":"","note":"做什么"}]

攻略内容：
${text || '（请看图片）'}`;

  const content = [{ type: 'text', text: prompt }];

  const hasImages = imageUrls?.length > 0;
  const sentImages = hasImages ? imageUrls.slice(0, MAX_IMAGES) : [];
  if (hasImages) {
    for (const url of sentImages) {
      content.push({ type: 'image_url', image_url: { url } });
    }
  }

  const model = hasImages ? 'qwen-vl-max' : 'qwen-plus';
  console.log(`[AI] Calling ${model} with ${text?.length || 0} chars text + ${sentImages.length}/${imageUrls?.length || 0} images`);

  try {
    const response = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${aiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content }],
        temperature: 0.1,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error(`[AI] API error ${response.status}:`, errText);
      return res.status(response.status).json({ error: `AI API 错误: ${response.status}` });
    }

    const data = await response.json();
    const aiText = data.choices?.[0]?.message?.content || '';
    console.log(`[AI] Raw response (first 500 chars):`, aiText.slice(0, 500));

    const locations = repairJson(aiText);
    if (!locations || !locations.length) {
      console.error('[AI] No valid JSON array extracted from response');
      return res.json({ success: false, error: 'AI 未返回有效地点数据', raw: aiText });
    }

    const validLocations = locations.filter(l => l && typeof l.name === 'string' && l.name.trim());
    console.log(`[AI] Extracted ${validLocations.length} locations (${[...new Set(validLocations.map(l => l.day))].sort().join(',')} days)`);
    res.json({ success: true, locations: validLocations });
  } catch (err) {
    console.error(`[AI] Error:`, err.message);
    res.status(500).json({ error: `AI 解析失败: ${err.message}` });
  }
});

// ─── Batch Transport: Amap facts + AI local knowledge ───

async function amapRoute(origin, destination, mode, amapKey) {
  const o = `${origin.lon},${origin.lat}`;
  const d = `${destination.lon},${destination.lat}`;
  const base = mode === 'walking'
    ? `https://restapi.amap.com/v3/direction/walking?origin=${o}&destination=${d}&key=${amapKey}`
    : `https://restapi.amap.com/v3/direction/driving?origin=${o}&destination=${d}&key=${amapKey}&strategy=10`;
  try {
    const r = await fetch(base);
    if (!r.ok) return null;
    const data = await r.json();
    if (data.status !== '1') return null;
    const paths = data.route?.paths;
    if (!paths?.length) return null;
    const p = paths[0];
    return {
      distance: Math.round(Number(p.distance) / 100) / 10,
      duration: Math.round(Number(p.duration) / 60),
    };
  } catch (e) {
    console.error(`[Amap/${mode}] Error:`, e.message);
    return null;
  }
}

app.post('/api/transport-batch', async (req, res) => {
  const { stops, aiKey, amapKey } = req.body;
  if (!aiKey) return res.status(400).json({ error: '请先配置 AI API Key' });
  if (!amapKey) return res.status(400).json({ error: '请先配置高德地图 API Key' });
  if (!stops?.length || stops.length < 2) return res.status(400).json({ error: '至少需要2个地点' });

  const segments = [];
  for (let i = 0; i < stops.length - 1; i++) {
    segments.push({ from: stops[i], to: stops[i + 1], index: i });
  }

  // Step 1: Amap factual data (parallel)
  console.log(`[Transport-Batch] Fetching Amap data for ${segments.length} segments...`);
  const amapResults = await Promise.all(segments.map(async (seg) => {
    const [walk, drive] = await Promise.all([
      amapRoute(seg.from, seg.to, 'walking', amapKey),
      amapRoute(seg.from, seg.to, 'driving', amapKey),
    ]);
    return { walk, drive };
  }));

  // Step 2: Build context for AI
  let segmentDesc = '';
  segments.forEach((seg, i) => {
    const a = amapResults[i];
    const isCross = seg.from.city && seg.to.city && seg.from.city !== seg.to.city;
    segmentDesc += `\n【第${i + 1}段】${seg.from.name}(${seg.from.city || ''}) → ${seg.to.name}(${seg.to.city || ''})`;
    segmentDesc += isCross ? `  [跨城]` : '';
    if (a.walk) segmentDesc += `\n  高德步行: ${a.walk.distance}km, ${a.walk.duration}分钟`;
    if (a.drive) segmentDesc += `\n  高德驾车: ${a.drive.distance}km, ${a.drive.duration}分钟`;
    segmentDesc += '\n';
  });

  const prompt = `你是资深旅行交通顾问，熟悉各城市的实际出行情况（包括地图上查不到的本地经验）。

以下是一个旅行行程的全部路段，每段都已给出高德地图的步行/驾车实测数据。请为每段推荐 2~3 种交通方式。

${segmentDesc}

核心要求：
1. 每段给出 2~3 种方案，按推荐程度排序
2. 每种方案标注 source 来源：
   - "map" = 基于地图可查的公共交通（地铁、公交、步行、打车等）
   - "local" = 地图上查不到但本地人/网友推荐的方式（景区内部巴士、旅游专线、跨境特殊交通、码头摆渡、免费穿梭巴士、缆车、特色步行路线等）
3. "map" 类的 detail 要写具体线路（如"港铁荃湾线 尖沙咀→中环"），保证可验证
4. "local" 类的 detail 要说清信息来源和注意事项（如"景区东门有免费循环巴士，约20分钟一班，非旺季可能停运"）
5. 短距离（步行<1km/15分钟）直接推荐步行，不需要多个方案
6. 跨城段重点推荐实际可行的跨城交通（如港珠澳大桥巴士、高铁、飞航等），不要推荐打车跨城
7. duration 写大约耗时，cost 写大约费用，tip 写一条最实用的建议
8. mode 简短（如"地铁""步行""公交""金巴"），icon 用 emoji

只返回 JSON 数组，不要任何其他文字：
[{"segment":0,"recommended":0,"options":[{"mode":"地铁","icon":"🚇","source":"map","detail":"具体路线","duration":"约15分钟","cost":"约5元","tip":"实用建议"}]}]

segment 是路段编号（从0开始），recommended 是推荐方案索引。`;

  console.log(`[Transport-Batch] Calling AI for ${segments.length} segments...`);

  try {
    const response = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${aiKey}`,
      },
      body: JSON.stringify({
        model: 'qwen-plus',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error(`[Transport-Batch] API error ${response.status}:`, errText);
      return res.status(response.status).json({ error: `AI API 错误: ${response.status}` });
    }

    const data = await response.json();
    const aiText = data.choices?.[0]?.message?.content || '';
    console.log(`[Transport-Batch] AI response (first 500 chars):`, aiText.slice(0, 500));

    const parsed = repairJson(aiText);
    if (!parsed?.length) {
      return res.json({ success: false, error: 'AI 未返回有效交通建议' });
    }

    const result = segments.map((seg, i) => {
      const aiSeg = parsed.find(p => p.segment === i) || parsed[i];
      const a = amapResults[i];
      return {
        fromIdx: i,
        toIdx: i + 1,
        amap: a,
        recommended: aiSeg?.recommended ?? 0,
        options: aiSeg?.options || [],
      };
    });

    console.log(`[Transport-Batch] Done: ${result.length} segments, ${result.reduce((s, r) => s + r.options.length, 0)} total options`);
    res.json({ success: true, segments: result });
  } catch (err) {
    console.error(`[Transport-Batch] Error:`, err.message);
    res.status(500).json({ error: `交通建议获取失败: ${err.message}` });
  }
});

app.listen(PORT, () => {
  console.log(`\n  🗺️  旅行攻略可视化器已启动`);
  console.log(`  📍 打开浏览器访问: http://localhost:${PORT}\n`);
});
