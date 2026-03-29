const url = 'http://xhslink.com/o/AcnBXGyZTg1';

async function test() {
  try {
    console.log('Fetching:', url);
    const r = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
    });
    console.log('Status:', r.status);
    console.log('Final URL:', r.url);

    const html = await r.text();
    console.log('HTML length:', html.length);

    const stateMatch = html.match(/window\.__INITIAL_STATE__\s*=\s*({.+?})\s*<\/script>/s);
    console.log('Has __INITIAL_STATE__:', !!stateMatch);

    if (stateMatch) {
      try {
        const cleaned = stateMatch[1].replace(/undefined/g, 'null');
        const state = JSON.parse(cleaned);
        const noteMap = state?.note?.noteDetailMap || {};
        const firstId = state?.note?.firstNoteId || Object.keys(noteMap)[0];
        if (firstId && noteMap[firstId]) {
          const note = noteMap[firstId].note;
          console.log('\n=== NOTE DATA ===');
          console.log('Title:', note.title);
          console.log('Desc:', note.desc?.slice(0, 300));
          console.log('Type:', note.type);
          console.log('Images:', note.imageList?.length || 0);
          console.log('Has video:', !!note.video);
        }
      } catch (e) {
        console.log('JSON parse error:', e.message);
      }
    }

    // Try meta tags
    const titleMatch = html.match(/<title>([^<]*)<\/title>/);
    console.log('\nMeta Title:', titleMatch?.[1] || 'none');

    const ogDesc = html.match(/property="og:description"\s+content="([^"]*)"/);
    console.log('OG Desc:', ogDesc?.[1]?.slice(0, 200) || 'none');
  } catch (e) {
    console.error('Error:', e.message);
  }
}

test();
