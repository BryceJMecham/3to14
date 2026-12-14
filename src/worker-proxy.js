const FEEDBACK_PATH = '/__portal-feedback/api';

function feedbackError(message, status) {
  return Response.json({ error: message }, { status });
}

function getIntegrationConfig(env) {
  try {
    const portal = new URL(env.PORTAL_FEEDBACK_API_ORIGIN);
    const website = new URL(env.PORTAL_FEEDBACK_SITE_URL);
    const websiteId = env.PORTAL_FEEDBACK_WEBSITE_ID;
    if (
      portal.protocol !== 'https:' ||
      portal.username ||
      portal.password ||
      portal.pathname !== '/' ||
      portal.search ||
      portal.hash ||
      website.protocol !== 'https:' ||
      website.username ||
      website.password ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(websiteId)
    )
      return null;
    return { portalOrigin: portal.origin, websiteOrigin: website.origin, websiteId };
  } catch {
    return null;
  }
}

export async function handlePortalFeedbackProxy(request, env) {
  const requestUrl = new URL(request.url);
  if (requestUrl.pathname !== FEEDBACK_PATH) return null;
  if (request.method !== 'GET' && request.method !== 'POST')
    return feedbackError('Method not allowed.', 405);

  const config = getIntegrationConfig(env);
  if (!config) return feedbackError('Portal feedback proxy is not configured correctly.', 500);
  if (request.headers.get('x-portal-feedback-website-id') !== config.websiteId)
    return feedbackError('Feedback access is configured for a different website.', 403);

  const headers = new Headers({
    Accept: 'application/json',
    Origin: config.websiteOrigin,
    'X-Portal-Feedback-Website-ID': config.websiteId,
  });
  const authorization = request.headers.get('authorization');
  const pageUrl = request.headers.get('x-portal-feedback-page');
  if (authorization) headers.set('Authorization', authorization);
  if (pageUrl) headers.set('X-Portal-Feedback-Page', pageUrl);

  let body;
  if (request.method === 'POST') {
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > 32768) return feedbackError('Feedback request is too large.', 413);
    body = await request.arrayBuffer();
    if (body.byteLength > 32768) return feedbackError('Feedback request is too large.', 413);
    headers.set('Content-Type', request.headers.get('content-type') || 'application/json');
  }

  try {
    const response = await fetch(new URL('/api/portal/website-feedback', config.portalOrigin), {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
    });
    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete('Access-Control-Allow-Origin');
    responseHeaders.delete('Access-Control-Allow-Methods');
    responseHeaders.delete('Access-Control-Allow-Headers');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    console.error('Portal feedback API request failed.', error);
    return feedbackError('The portal feedback service is unavailable.', 502);
  }
}
