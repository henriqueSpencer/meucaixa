// RFC 9728 — diz ao cliente MCP (Claude) QUEM autentica o /mcp: o Supabase Auth do projeto (OAuth 2.1).
// O cliente segue daqui para https://<ref>.supabase.co/.well-known/oauth-authorization-server/auth/v1.
const ISSUER = "https://umvtbondcihigdltspub.supabase.co/auth/v1";
export function onRequestGet(context) {
  const origin = new URL(context.request.url).origin;
  return new Response(JSON.stringify({
    resource: origin + "/mcp",
    authorization_servers: [ISSUER],
    bearer_methods_supported: ["header"],
    resource_name: "MeuCaixa",
  }), { headers: { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } });
}
