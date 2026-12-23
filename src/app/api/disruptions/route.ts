import { NextRequest } from 'next/server';
import { getDisruptions, getSettings, addDisruption, updateDisruption, deleteDisruption } from '@/lib/db';
import { getSessionUserId } from '@/lib/auth';
import { effectiveDisruptions } from '@/lib/effectiveDisruptions';
import type { ScheduleDisruption } from '@/types';
import { versionedJson } from '@/lib/versionedJson';

function unauth() {
  return Response.json({ error: 'Unauthorized' }, { status: 401 });
}

export async function GET(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    return await versionedJson(request, userId, async () => (
      effectiveDisruptions(userId, await getDisruptions(userId), await getSettings(userId))
    ));
  } catch {
    console.error('GET /api/disruptions failed');
    return Response.json({ error: 'Could not load data.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const body: ScheduleDisruption = await request.json();
    await addDisruption(body, userId);
    return Response.json({ success: true });
  } catch {
    console.error('POST /api/disruptions failed');
    return Response.json({ error: 'Failed to add disruption' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const body: ScheduleDisruption = await request.json();
    await updateDisruption(body, userId);
    return Response.json({ success: true });
  } catch {
    console.error('PUT /api/disruptions failed');
    return Response.json({ error: 'Failed to update disruption' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const userId = await getSessionUserId(request);
    if (!userId) return unauth();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return Response.json({ error: 'Missing id' }, { status: 400 });
    await deleteDisruption(id, userId);
    return Response.json({ success: true });
  } catch {
    console.error('DELETE /api/disruptions failed');
    return Response.json({ error: 'Failed to delete disruption' }, { status: 500 });
  }
}
