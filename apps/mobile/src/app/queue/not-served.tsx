import type { RoleAssignmentRow } from '@wp/domain';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { NotServedScreen } from '../../components/queue/NotServedScreen';
import { supabase } from '../../lib/supabase';
import { colors } from '../../lib/theme';
import { useOnline } from '../../lib/useOnline';
import { useWebTitle } from '../../lib/useWebTitle';
import { useStaffCenter, type StaffCenterRef } from '../../lib/useStaffCenter';

// `/queue/not-served` (05 B7; spec UX §5 Entry, API "Mobile routes"; D-51 route params are untrusted). Pushed from the
// Queue "More" sheet over the home route, so the Queue's polling pauses while it is open. It reads NO params: the
// center is the staff active-center UI preference (`useStaffCenter`) over the signed-in user's own assignments, as on
// the staff home. With no session, no staff center, or a choice still to make, it leaves for the home route, which
// owns sign-in and the chooser. Leaving (Back, access changed) returns to the home route, which re-reads on focus.

const ASSIGNMENT_COLUMNS =
  'id, role, center_id, center_name, center_slug, center_location, center_timezone';

const leave = () => {
  if (router.canGoBack()) router.back();
  else router.replace('/');
};

export default function NotServedRoute() {
  const online = useOnline();
  const [userId, setUserId] = useState<string | null | undefined>(undefined);
  const [centers, setCenters] = useState<StaffCenterRef[] | null>(null);
  useWebTitle('Not served · Wellness Pass');

  useEffect(() => {
    let live = true;
    void (async () => {
      const { data } = await supabase.auth.getSession();
      const id = data.session?.user.id ?? null;
      if (!live) return;
      setUserId(id);
      if (!id) return;
      const { data: rows, error } = await supabase
        .from('my_role_assignments')
        .select(ASSIGNMENT_COLUMNS);
      if (!live) return;
      if (error) {
        setCenters([]);
        return;
      }
      const list: StaffCenterRef[] = [];
      for (const r of (rows ?? []) as RoleAssignmentRow[]) {
        if ((r.role === 'staff' || r.role === 'center_admin') && r.center_id !== null) {
          list.push({ id: r.center_id, name: r.center_name ?? '' });
        }
      }
      setCenters(list);
    })().catch(() => {
      if (live) setCenters([]);
    });
    return () => {
      live = false;
    };
  }, []);

  const known = useMemo(() => centers ?? [], [centers]);
  const { centerId, needsChoice } = useStaffCenter(userId ?? '', known);
  const center = centerId ? known.find((c) => c.id === centerId) : undefined;
  const nothingHere = userId === null || (centers !== null && (known.length === 0 || needsChoice));

  useEffect(() => {
    if (nothingHere) leave();
  }, [nothingHere]);

  // forbidden / center_inactive: the screen shows §2g and its "OK" leaves; a session that ended leaves at once.
  const onAccessChanged = useCallback((code: string) => {
    if (code === 'unauthorized' || code === 'pin_change_required') leave();
  }, []);

  if (!center) {
    return (
      <View style={s.screen}>
        <ActivityIndicator accessibilityLabel="Loading" color={colors.green} />
      </View>
    );
  }
  return (
    <View style={s.fill}>
      <NotServedScreen
        key={center.id}
        centerId={center.id}
        centerName={center.name}
        online={online}
        onBack={leave}
        onAccessChanged={onAccessChanged}
      />
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.cream },
  screen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.cream,
  },
});
