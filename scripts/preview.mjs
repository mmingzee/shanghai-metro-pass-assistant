import { createServer } from 'node:http';
import worker from '../dist/server/index.js';
const port = Number(process.env.PORT || process.env.SITES_PREVIEW_PORT || 4173);
createServer(async (req, res) => {
  try {
    if (req.url === '/__mobile-preview') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>手机布局预览</title><style>body{margin:20px;font:16px sans-serif;background:#dfe7e3;color:#173e36}header{margin-bottom:14px}select{font:inherit;padding:8px}iframe{display:block;width:390px;height:844px;border:1px solid #8fa59b;background:white;margin:auto}</style><header><label>预览宽度 <select id="width"><option value="360">360 像素</option><option value="390" selected>390 像素</option><option value="430">430 像素</option></select></label></header><iframe id="phone" title="手机界面" src="/"></iframe><script>document.getElementById('width').addEventListener('change',e=>{document.getElementById('phone').style.width=e.target.value+'px'});</script></html>`);
      return;
    }
    const request = new Request('http://localhost:' + port + req.url, { method: req.method, headers: req.headers });
    const response = await worker.fetch(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: '预览服务错误。' }));
  }
}).listen(port, '0.0.0.0', () => console.log('Metro pass preview listening on ' + port));
