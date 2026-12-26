// Runs on Cloudflare, not on the phone. It adds the USDA key, so the key never appears in the app or the repository.
// Set it in Cloudflare: Settings > Variables and Secrets > USDA_KEY (type: Secret).
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': status === 200 ? 'public, max-age=86400' : 'no-store' },
});

export async function onRequestGet({ request, env }) {
  const codes = (new URL(request.url).searchParams.get('codes') || '').split(',');
  if (codes.length > 5 || !codes.every(c => /^\d{1,14}$/.test(c))) return json({ error: 'Send barcode digits only.' }, 400);
  if (!env.USDA_KEY) return json({ error: 'USDA_KEY is not set.' }, 503);
  const res = await fetch('https://api.nal.usda.gov/fdc/v1/foods/search?dataType=Branded&pageSize=25&query=' + encodeURIComponent(codes.join(' ')), { headers: { 'X-Api-Key': env.USDA_KEY } });
  if (!res.ok) return json({ error: 'USDA answered ' + res.status }, 502);
  const { foods = [] } = await res.json();
  return json({ foods: foods.map(({ fdcId, gtinUpc, description, brandName, brandOwner, ingredients, modifiedDate, publishedDate }) => ({ fdcId, gtinUpc, description, brandName, brandOwner, ingredients, modifiedDate, publishedDate })) });
}
