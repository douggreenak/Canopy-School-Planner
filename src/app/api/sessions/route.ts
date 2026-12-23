import { listSessions, deleteSessionById, deleteOtherSessions } from '@/lib/db';
import { getSessionUserId, getSessionToken } from '@/lib/auth';

function unauth() {
  return Response.json({ error: 'Unauthorized' }, { status: 401 });
}

export async function GET(request: Request) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    return Response.json(await listSessions(userId, getSessionToken(request) ?? undefined));
  } catch {
    console.error('GET /api/sessions failed');
    return Response.json({ error: 'Could not load data.' }, { status: 500 });
  }
}

// ?id=… signs out that one session; ?others=1 signs out every session but this one.
export async function DELETE(request: Request) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (id) {
      if (!(await deleteSessionById(userId, id))) return Response.json({ error: 'No such session.' }, { status: 404 });
    } else if (searchParams.get('others') === '1') {
      await deleteOtherSessions(userId, getSessionToken(request) ?? undefined);
    } else {
      return Response.json({ error: 'Missing id' }, { status: 400 });
    }
    return Response.json({ success: true });
  } catch {
    console.error('DELETE /api/sessions failed');
    return Response.json({ error: 'Failed to sign out' }, { status: 500 });
  }
}
