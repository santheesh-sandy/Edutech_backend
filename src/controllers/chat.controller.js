// /api/chat: AI chatbot (the shared chat code does its own origin check and rate limit)
export function chatController({ chat, config }) {
  return {
    chat: async (req, res, next) => {
      try {
        const r = await chat.handle(new Request(new URL(req.originalUrl, config.publicUrl), {
          method: req.method,
          headers: { ...req.headers, 'x-forwarded-for': req.ip || '' },
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body,
        }));
        res.status(r.status);
        r.headers.forEach((v, k) => res.set(k, v));
        res.end(Buffer.from(await r.arrayBuffer()));
      } catch (e) { next(e); }
    },
  };
}
