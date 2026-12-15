// RFC 9728 — diz ao cliente MCP (Claude) QUEM autentica o conector: o Supabase Auth do projeto (OAuth 2.1).
// Atende /.well-known/oauth-protected-resource, …/mcp e …/mcp/<apelido> (este catch-all também pega a raiz).
// O "resource" devolvido tem de ser EXATAMENTE a URL que o usuário cadastrou no conector — por isso
// /mcp/airbnb (segunda conexão, de outra conta) responde com o próprio caminho, não com /mcp.
const ISSUER = "https://umvtbondcihigdltspub.supabase.co/auth/v1";
export function onRequestGet(context) {
  const origin = new URL(context.request.url).origin;
  const p = [].concat(context.params.path || []).join("/") || "mcp"; // sem caminho = o conector principal
  if (!/^mcp(\/[a-z0-9_-]{1,40})?$/i.test(p)) return new Response("not found", { status: 404 });
  return new Response(JSON.stringify({
    resource: origin + "/" + p,
    authorization_servers: [ISSUER],
    bearer_methods_supported: ["header"],
    resource_name: "MeuCaixa",
  }), { headers: { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } });
}
