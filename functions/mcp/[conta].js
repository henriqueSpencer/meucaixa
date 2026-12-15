// /mcp/<apelido> — o MESMO servidor de /mcp, num endereço próprio. Serve pra cadastrar no Claude um segundo
// conector apontando pra outra conta do MeuCaixa (ex.: /mcp/airbnb): o apelido é só rótulo — quem define a
// conta enxergada é o login usado na hora de autorizar, nunca a URL.
export { onRequestPost, onRequestGet, onRequestDelete, onRequestOptions } from "../mcp.js";
