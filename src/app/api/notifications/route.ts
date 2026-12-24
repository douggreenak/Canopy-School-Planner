import { savePushSubscription, deletePushSubscription, getVapidKeys } from '@/lib/db';
import { getSessionUserId, getSessionToken } from '@/lib/auth';
import { isPushEndpoint } from '@/lib/pushEndpoint';
import { sendToUser } from '@/lib/notifications';

function unauth() {
  return Response.json({ error: 'Unauthorized' }, { status: 401 });
}
const failed = () => Response.json({ error: 'Could not update notifications.' }, { status: 500 });

/** The server's public key, which a browser needs before it can subscribe. */
export async function GET(request: Request) {
  try {
    if (!(await getSessionUserId(request))) return unauth();
    return Response.json({ publicKey: (await getVapidKeys()).publicKey });
  } catch {
    return failed();
  }
}

// { subscription } turns notifications on for this device; { test: true } sends one.
export async function POST(request: Request) {
  try {
    const userId = await getSessionUserId(request);
    const token = getSessionToken(request);
    if (!userId || !token) return unauth();
    const body = await request.json();
    if (body?.test === true) {
      const sent = await sendToUser(userId, { title: 'Canopy', body: 'Notifications are working.', url: '/settings', tag: 'test' });
      return Response.json({ sent });
    }
    const { endpoint, keys } = body?.subscription ?? {};
    const short = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
    if (!isPushEndpoint(endpoint) || !short(keys?.p256dh) || !short(keys?.auth)) {
      return Response.json({ error: 'That is not a valid push subscription.' }, { status: 400 });
    }
    await savePushSubscription(userId, token, { endpoint, p256dh: keys.p256dh, auth: keys.auth });
    return Response.json({ success: true });
  } catch {
    return failed();
  }
}

export async function DELETE(request: Request) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const { endpoint } = await request.json();
    if (typeof endpoint !== 'string') return Response.json({ error: 'Missing endpoint' }, { status: 400 });
    await deletePushSubscription(userId, endpoint);
    return Response.json({ success: true });
  } catch {
    return failed();
  }
}
