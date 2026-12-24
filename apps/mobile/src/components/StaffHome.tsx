import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import { colors } from '../lib/theme';
import { useStaffCenter } from '../lib/useStaffCenter';
import { QueueMoreSheet } from './queue/QueueMoreSheet';
import { QueueScreen } from './queue/QueueScreen';
import { StaffCenterChooser } from './StaffCenterChooser';

export type HomeCenter = { id: string; name: string; location: string | null; role: 'staff' | 'center_admin' };

type Props = {
  /** Signed-in user (key of the stored center choice). */
  userId: string;
  displayName: string;
  centers: readonly HomeCenter[];
  online: boolean;
  onSignOut: () => void;
  /** Set only when the person has ≥ 1 readable membership (03 UX §9c): Member view in the chooser and in More. */
  onMemberView?: () => void;
  /** Re-read profile, roles and memberships (Index `load`): the Queue's access-changed path ends here. */
  onRefresh: () => void | Promise<void>;
  onTestError?: () => void;
  /** 14-B (ruling R25): web page title reporter from Index; undefined on native. */
  onWebTitle?: (t: string) => void;
};

const FOCUS_DELAY_MS = 150;

// Staff branch of the home route (05 B5; spec UX §1, §2h; D-29; architect ruling F2 (a), plan D-8): the chooser or the
// Queue for the active center, rendered IN PLACE (no navigation), so Index keeps every 02/03/04 duty (role re-read,
// ENDED notice, unsolicited sign-out, user change). "Change" opens the chooser as a full-screen modal; "More" opens the
// More sheet. The active center is a device UI preference only (`useStaffCenter`), never authZ.
export function StaffHome({ userId, displayName, centers, online, onSignOut, onMemberView, onRefresh, onTestError, onWebTitle }: Props) {
  const { centerId, needsChoice, lostCenterName, choose } = useStaffCenter(userId, centers);
  const [changing, setChanging] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // After a choice in the Change modal: announce "Showing … queue." and focus the Queue header center name, once.
  const [pendingFocus, setPendingFocus] = useState<{ id: string } | null>(null);
  const centerNameRef = useRef<ComponentRef<typeof Text> | null>(null);
  const moreButtonRef = useRef<ComponentRef<typeof View> | null>(null);

  const current = centerId ? centers.find((c) => c.id === centerId) : undefined;

  useEffect(() => {
    if (!pendingFocus || !current || current.id !== pendingFocus.id) return;
    const name = current.name;
    const t = setTimeout(() => {
      setPendingFocus(null);
      AccessibilityInfo.announceForAccessibility(`Showing ${name} queue.`);
      if (centerNameRef.current) AccessibilityInfo.sendAccessibilityEvent(centerNameRef.current, 'focus');
    }, FOCUS_DELAY_MS);
    return () => clearTimeout(t);
  }, [pendingFocus, current]);

  const onAccessChanged = useCallback(() => {
    void onRefresh();
  }, [onRefresh]);

  const chooseInModal = useCallback(
    (id: string) => {
      setChanging(false);
      setPendingFocus({ id });
      void choose(id);
    },
    [choose],
  );

  const openMemberView = useCallback(() => {
    setMoreOpen(false);
    onMemberView?.();
  }, [onMemberView]);

  const queueShown = !(needsChoice || centers.length === 0) && current != null;
  useEffect(() => {
    onWebTitle?.(queueShown ? 'Queue · Wellness Pass' : 'Wellness Pass');
    return () => onWebTitle?.('Wellness Pass');
  }, [queueShown, onWebTitle]);

  if (needsChoice || (centers.length === 0)) {
    return (
      <StaffCenterChooser
        centers={centers}
        displayName={displayName}
        selectedId={null}
        lostCenterName={lostCenterName}
        offline={!online}
        onChoose={(id) => void choose(id)}
        onSignOut={onSignOut}
        onMemberView={onMemberView}
        onTestError={onTestError}
      />
    );
  }
  if (!current) {
    // The stored choice is still being read (two or more centers): a blank screen for that moment.
    return <View style={s.screen} />;
  }
  return (
    <View style={s.screen}>
      <QueueScreen
        centerId={current.id}
        centerName={current.name}
        canChange={centers.length >= 2}
        onChange={() => setChanging(true)}
        onMore={() => setMoreOpen(true)}
        online={online}
        onAccessChanged={onAccessChanged}
        centerNameRef={centerNameRef}
        moreButtonRef={moreButtonRef}
        onSignOut={onSignOut}
      />
      <QueueMoreSheet
        visible={moreOpen}
        onClose={() => setMoreOpen(false)}
        onSignOut={() => {
          setMoreOpen(false);
          onSignOut();
        }}
        onMemberView={onMemberView ? openMemberView : undefined}
        isCenterAdmin={current.role === 'center_admin'}
        returnFocusTo={moreButtonRef}
      />
      {changing ? (
        <StaffCenterChooser
          centers={centers}
          displayName={displayName}
          selectedId={current.id}
          offline={!online}
          onChoose={chooseInModal}
          onSignOut={onSignOut}
          onClose={() => setChanging(false)}
        />
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
});
