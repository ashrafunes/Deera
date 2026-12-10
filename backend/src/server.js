import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import OpenAI from 'openai';

const app = express();
const port = Number(process.env.PORT || 8080);
const appToken = process.env.DEERA_APP_TOKEN || '';
const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: true, methods: ['GET','POST','OPTIONS'], allowedHeaders: ['Content-Type','Authorization'] }));
app.use(express.json({ limit: '1mb' }));
app.use('/api/', rateLimit({ windowMs: 60_000, limit: 45, standardHeaders: 'draft-7', legacyHeaders: false }));

function requireAppToken(req, res, next) {
  if (!appToken) return res.status(503).json({ error: 'server_not_configured', message: 'DEERA_APP_TOKEN is not configured.' });
  const supplied = (req.headers.authorization || '').replace(/^Bearer\\s+/i, '');
  if (supplied.length !== appToken.length || supplied !== appToken) return res.status(401).json({ error: 'unauthorized' });
  next();
}

app.get('/health', (_req, res) => res.json({
  ok: true,
  service: 'Deera API',
  aiConfigured: Boolean(openai),
  proZoneConfigured: Boolean(process.env.PROZONE_API_BASE_URL && process.env.PROZONE_API_TOKEN)
}));

app.post('/api/ai/chat', requireAppToken, async (req, res) => {
  if (!openai) return res.status(503).json({ error: 'ai_not_configured', message: 'Add OPENAI_API_KEY to the server environment.' });
  const message = String(req.body?.message || '').trim();
  if (!message || message.length > 4000) return res.status(400).json({ error: 'invalid_message' });
  const context = req.body?.businessContext && typeof req.body.businessContext === 'object'
    ? JSON.stringify(req.body.businessContext).slice(0, 18000) : '{}';
  try {
    const response = await openai.responses.create({
      model: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
      instructions: 'You are Deera AI, an Arabic Egyptian business assistant. Answer in clear Egyptian Arabic. Use only the supplied Deera business data; never invent sales, stock, customer, or shipment facts. If the data is insufficient, say so. Never claim to have created, cancelled, edited, or shipped anything. For financial or shipping actions, explain the proposed action and require explicit confirmation in the app.',
      input: 'بيانات النشاط الحالية بصيغة JSON:\n' + context + '\n\nسؤال المستخدم: ' + message
    });
    res.json({ answer: response.output_text || 'لم أتمكن من تكوين رد واضح.' });
  } catch (error) {
    console.error('AI request failed:', error?.message || error);
    res.status(502).json({ error: 'ai_request_failed', message: 'تعذر الاتصال بخدمة الذكاء الاصطناعي.' });
  }
});

app.get('/api/shipping/status', requireAppToken, (_req, res) => {
  const configured = Boolean(process.env.PROZONE_API_BASE_URL && process.env.PROZONE_API_TOKEN);
  if (!configured) return res.status(503).json({ error: 'courier_not_configured', provider: 'Pro Zone', message: 'يلزم تفعيل وصول API الرسمي من شركة الشحن قبل تشغيل الربط.' });
  res.status(501).json({ error: 'provider_adapter_pending', provider: 'Pro Zone', message: 'تم تجهيز نقطة الربط الآمنة. يلزم توثيق API الرسمي ونقاطه قبل إرسال أو تتبع الشحنات.' });
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'server_error' });
});

app.listen(port, () => console.log(`Deera API listening on ${port}`));
