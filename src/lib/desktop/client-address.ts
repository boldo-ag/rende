/**
 * O endereço de quem chama, do jeito que chega atrás do Caddy (para o limite da troca do código do app
 * desktop). `X-Forwarded-For` é o que o Caddy escreve (o primeiro é o cliente); sem ele (dev), `X-Real-IP`;
 * sem os dois, uma chave só — que em `localhost` é o comportamento certo. Do outro app nosso.
 */

export function clientAddress(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded !== null && forwarded !== '') return forwarded.split(',')[0]?.trim() ?? 'unknown';
  return headers.get('x-real-ip') ?? 'unknown';
}
