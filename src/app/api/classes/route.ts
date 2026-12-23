import { NextRequest } from 'next/server';
import { getClasses, addClass, updateClass, deleteClass, setClassOrder, setClassTarget } from '@/lib/db';
import { getSessionUserId } from '@/lib/auth';
import type { SchoolClass } from '@/types';
import { jsonWithEtag } from '@/lib/jsonWithEtag';

function unauth() {
  return Response.json({ error: 'Unauthorized' }, { status: 401 });
}

export async function GET(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const classes = await getClasses(userId);
    return jsonWithEtag(request, classes);
  } catch {
    console.error('GET /api/classes failed');
    return Response.json({ error: 'Could not load data.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const body: SchoolClass = await request.json();
    await addClass(body, userId);
    return Response.json({ success: true });
  } catch {
    console.error('POST /api/classes failed');
    return Response.json({ error: 'Failed to add class' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const body: SchoolClass = await request.json();
    await updateClass(body, userId);
    return Response.json({ success: true });
  } catch {
    console.error('PUT /api/classes failed');
    return Response.json({ error: 'Failed to update class' }, { status: 500 });
  }
}

// Two small updates that don't send a whole class:
//   { order }             drag-to-reorder: the full list of ids in display order
//   { id, targetPercent } set a class's target grade (null clears it)
export async function PATCH(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const body: { order?: unknown; id?: unknown; targetPercent?: unknown } = await request.json();
    if (typeof body.id === 'string' && body.targetPercent !== undefined) {
      const target = body.targetPercent;
      if (target !== null && !(typeof target === 'number' && target >= 1 && target <= 100)) {
        return Response.json({ error: 'A target must be between 1 and 100.' }, { status: 400 });
      }
      await setClassTarget(userId, body.id, target);
      return Response.json({ success: true });
    }
    if (!Array.isArray(body.order) || !body.order.every((id) => typeof id === 'string')) {
      return Response.json({ error: 'Missing or invalid order' }, { status: 400 });
    }
    await setClassOrder(userId, body.order);
    return Response.json({ success: true });
  } catch {
    console.error('PATCH /api/classes failed');
    return Response.json({ error: 'Failed to update classes' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return Response.json({ error: 'Missing id' }, { status: 400 });
    await deleteClass(id, userId);
    return Response.json({ success: true });
  } catch {
    console.error('DELETE /api/classes failed');
    return Response.json({ error: 'Failed to delete class' }, { status: 500 });
  }
}
