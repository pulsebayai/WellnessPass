import { errorCopy, formatToken } from '@wp/domain';
import { useCallback, useContext, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  AccessibilityInfo,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { fetchUnservedVisits, UNSERVED_PAGE_SIZE } from '../../lib/queue';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import { webHiddenProps } from '../../lib/webProps';
import { OfflineBanner } from '../OfflineBanner';
import { TryAgain } from '../TryAgain';
import { WebRefreshButton } from '../web/WebRefreshButton';
import { CancelSheet, endReasonText, serviceDayText } from './CancelSheet';
import { tokenDigits } from './QueueOrderCard';

// Not served (05 B7; spec AC-31, UX §5, §2g; owner Q-6; D-41, D-51, D-55, D-57). Cancelled visits of the last 7
// service days whose shake was not served, newest first, 50 per page + "Show more". Read once on open and on
// pull-to-refresh only (no polling). "Refund 1 credit…" opens `CancelSheet` in refund mode; success marks the row
// "✓ Refunded" (never offered twice) with a polite toast. Own visits are never offered (D-41). The center comes from
// the caller (the route's own reads), never from a link.

type AccessCode = 'forbidden' | 'center_inactive' | 'unauthorized' | 'pin_change_required';

type Props = {
  centerId: string;
  centerName: string;
  online: boolean;
  onBack(): void;
  onAccessChanged(code: AccessCode): void;
};

const TOAST_MS = 4_000;
const OFFLINE_REASON = 'Connect to the internet to refund.';

type Load = { status: 'loading' | 'ok' | 'error'; rows: StaffQueueRow[]; hasMore: boolean };
type Toast = { text: string; n: number };

export function NotServedScreen({ centerId, centerName, online, onBack, onAccessChanged }: Props) {
  // Edge-to-edge: clear the Android nav bar by the dynamic bottom inset (0 with gesture navigation; owner B9(g), #68).
  // The provider is ExpoRoot's SafeAreaProvider; without one (bare component renders) the inset is 0.
  const bottomInset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const [load, setLoad] = useState<Load>({ status: 'loading', rows: [], hasMore: false });
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refunded, setRefunded] = useState<ReadonlySet<string>>(() => new Set());
  const [sheetRow, setSheetRow] = useState<StaffQueueRow | null>(null);
  const [access, setAccess] = useState<'forbidden' | 'center_inactive' | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const mounted = useRef(true);
  const seq = useRef(0);
  const counter = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = useRef(onAccessChanged);
  notify.current = onAccessChanged;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  /** First page (open, pull-to-refresh, Try again): replaces the list. */
  const readFirst = useCallback(async () => {
    const n = ++seq.current;
    try {
      const rows = await fetchUnservedVisits(centerId, 0);
      if (!mounted.current || n !== seq.current) return;
      setLoad({ status: 'ok', rows, hasMore: rows.length === UNSERVED_PAGE_SIZE });
    } catch {
      if (!mounted.current || n !== seq.current) return;
      setLoad((prev) =>
        prev.status === 'ok' ? prev : { status: 'error', rows: [], hasMore: false },
      );
    }
  }, [centerId]);

  useEffect(() => {
    void readFirst();
  }, [readFirst]);

  const showMore = useCallback(async () => {
    if (loadingMore) return;
    const n = seq.current;
    const offset = load.rows.length;
    setLoadingMore(true);
    try {
      const rows = await fetchUnservedVisits(centerId, offset);
      if (!mounted.current || n !== seq.current) return;
      setLoad((prev) => ({
        status: 'ok',
        rows: [...prev.rows, ...rows],
        hasMore: rows.length === UNSERVED_PAGE_SIZE,
      }));
    } catch {
      // The list stays; "Show more" stays available for another try.
    } finally {
      if (mounted.current) setLoadingMore(false);
    }
  }, [centerId, load.rows.length, loadingMore]);

  const onPullRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await readFirst();
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }, [readFirst]);

  const retryFirst = useCallback(() => {
    setLoad({ status: 'loading', rows: [], hasMore: false });
    void readFirst();
  }, [readFirst]);

  const showToast = useCallback((text: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    counter.current += 1;
    setToast({ text, n: counter.current });
    toastTimer.current = setTimeout(() => {
      toastTimer.current = null;
      if (mounted.current) setToast(null);
    }, TOAST_MS);
  }, []);

  const onRefundDone = useCallback(() => {
    const row = sheetRow;
    setSheetRow(null);
    if (!row) return;
    setRefunded((prev) => new Set(prev).add(row.visit_id));
    showToast(`1 credit refunded for token ${formatToken(row.token_no)}.`);
  }, [sheetRow, showToast]);

  const onRefused = useCallback((code: string) => {
    if (!mounted.current) return;
    if (code === 'already_refunded') {
      // B9 (f): the row behind switches to "✓ Refunded" at once; the sheet stays open with its line; no toast.
      const id = sheetRow?.visit_id;
      if (id) setRefunded((prev) => new Set(prev).add(id));
      return;
    }
    if (code === 'forbidden' || code === 'center_inactive') {
      setSheetRow(null);
      if (code === 'forbidden') notify.current('forbidden');
      setAccess(code);
    } else if (code === 'unauthorized' || code === 'pin_change_required') {
      setSheetRow(null);
      notify.current(code);
    }
  }, [sheetRow]);

  if (access) {
    return (
      <AccessScreen
        title={
          access === 'forbidden'
            ? `You no longer have access to the queue at ${centerName}`
            : errorCopy('center_inactive', { surface: 'queue', center: centerName })
        }
        body={
          access === 'forbidden'
            ? 'Ask your center admin if this is a mistake.'
            : 'Queue actions are paused while the center is turned off. Ask your center admin.'
        }
        onOk={onBack}
      />
    );
  }

  return (
    <View style={s.screen}>
      {/* Back sits in a fixed header outside the list, clear of the edge-to-edge status bar (B8). */}
      <View style={s.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={onBack}
          style={s.back}
        >
          <Text style={s.backText}>Back</Text>
        </Pressable>
        <WebRefreshButton label="Refresh list" onPress={() => void onPullRefresh()} />
      </View>
      <ScrollView
        contentContainerStyle={[s.content, { paddingBottom: CONTENT_PADDING_BOTTOM + bottomInset }]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onPullRefresh}
            accessibilityLabel="Refresh list"
            colors={[colors.green]}
          />
        }
      >
        {!online ? <OfflineBanner /> : null}
        <Text accessibilityRole="header" style={s.h1}>
          Not served
        </Text>
        <Text style={s.body}>
          {`Visits at ${centerName} from the last 7 days where the shake was not served. Refund only if the member should get the credit back.`}
        </Text>
        <View accessibilityLiveRegion="polite">
          {toast ? (
            <View key={toast.n} style={s.toast}>
              <Text style={s.glyph} importantForAccessibility="no" {...webHiddenProps()}>
                ✓
              </Text>
              <Text style={s.toastText}>{toast.text}</Text>
            </View>
          ) : null}
        </View>
        {load.status === 'loading' ? <Text style={s.body}>Loading visits…</Text> : null}
        {load.status === 'error' ? <LoadError onRetry={retryFirst} /> : null}
        {load.status === 'ok' && load.rows.length === 0 ? (
          <View style={s.empty}>
            <Text style={s.body}>No unserved visits in the last 7 days.</Text>
          </View>
        ) : null}
        {load.status === 'ok'
          ? load.rows.map((row) => (
              <NotServedRow
                key={row.visit_id}
                row={row}
                refunded={row.refunded || refunded.has(row.visit_id)}
                online={online}
                onRefund={() => {
                  if (online) setSheetRow(row);
                }}
              />
            ))
          : null}
        {load.status === 'ok' && load.hasMore ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Show more"
            accessibilityState={{ disabled: loadingMore, busy: loadingMore }}
            onPress={() => void showMore()}
            style={s.more}
          >
            <Text style={s.moreText}>Show more</Text>
          </Pressable>
        ) : null}
      </ScrollView>
      {sheetRow ? (
        <CancelSheet
          key={sheetRow.visit_id}
          mode="refund"
          row={sheetRow}
          centerName={centerName}
          onDone={onRefundDone}
          onClose={() => setSheetRow(null)}
          onRefused={onRefused}
        />
      ) : null}
    </View>
  );
}

function NotServedRow({
  row,
  refunded,
  online,
  onRefund,
}: {
  row: StaffQueueRow;
  refunded: boolean;
  online: boolean;
  onRefund(): void;
}) {
  const token = formatToken(row.token_no);
  const day = serviceDayText(row.service_day);
  const status = endReasonText(row.end_reason);
  return (
    <View testID={`not-served-row-${row.visit_id}`} style={s.row}>
      <View
        accessible
        accessibilityLabel={`Token ${tokenDigits(row.token_no)}, ${day}, ${row.member_name ?? ''}, ${status}.`}
        style={s.rowText}
      >
        <Text style={s.token} maxFontSizeMultiplier={1.5}>
          {token}
        </Text>
        <Text style={s.muted}>{day}</Text>
        {row.member_name ? <Text style={s.name}>{row.member_name}</Text> : null}
        <Text style={s.body}>{status}</Text>
      </View>
      <View style={s.rowSide}>
        {row.is_own ? (
          <Text style={s.muted}>Your own visit</Text>
        ) : refunded ? (
          <View style={s.refunded}>
            <Text style={s.glyph} importantForAccessibility="no" {...webHiddenProps()}>
              ✓
            </Text>
            <Text testID={`not-served-refunded-${row.visit_id}`} style={s.body}>
              Refunded
            </Text>
          </View>
        ) : (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Refund 1 credit, token ${tokenDigits(row.token_no)}`}
              accessibilityState={{ disabled: !online }}
              disabled={!online}
              onPress={onRefund}
              style={[s.refund, online ? null : s.refundDisabled]}
            >
              <Text style={[s.refundText, online ? null : s.mutedInk]}>Refund 1 credit…</Text>
            </Pressable>
            {!online ? <Text style={s.muted}>{OFFLINE_REASON}</Text> : null}
          </>
        )}
      </View>
    </View>
  );
}

function LoadError({ onRetry }: { onRetry(): void }) {
  const ref = useRef<ComponentRef<typeof Text> | null>(null);
  useEffect(() => {
    if (ref.current) AccessibilityInfo.sendAccessibilityEvent(ref.current, 'focus');
  }, []);
  return (
    <View style={s.loadError}>
      <View style={s.errorRow}>
        <Text style={s.errorGlyph} importantForAccessibility="no" {...webHiddenProps()}>
          !
        </Text>
        <Text ref={ref} style={s.errorText}>
          We couldn't load these visits.
        </Text>
      </View>
      <TryAgain onPress={onRetry} />
    </View>
  );
}

function AccessScreen({ title, body, onOk }: { title: string; body: string; onOk(): void }) {
  const h1 = useRef<ComponentRef<typeof Text> | null>(null);
  useEffect(() => {
    if (h1.current) AccessibilityInfo.sendAccessibilityEvent(h1.current, 'focus');
  }, []);
  return (
    <View style={s.access}>
      <View style={s.errorRow}>
        <Text style={s.infoGlyph} importantForAccessibility="no" {...webHiddenProps()}>
          i
        </Text>
        <Text ref={h1} accessibilityRole="header" style={s.accessTitle}>
          {title}
        </Text>
      </View>
      <Text style={s.body}>{body}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="OK"
        onPress={onOk}
        style={s.primary}
      >
        <Text style={s.primaryText}>OK</Text>
      </Pressable>
    </View>
  );
}

const CONTENT_PADDING_BOTTOM = 32;

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  header: { paddingTop: 48, paddingHorizontal: 16 },
  content: { padding: 16, paddingBottom: CONTENT_PADDING_BOTTOM, gap: 12 },
  back: { minHeight: 48, minWidth: 48, justifyContent: 'center', alignSelf: 'flex-start' },
  backText: { color: colors.green, fontSize: 16, fontWeight: '600' },
  h1: { color: colors.ink, fontSize: 24, fontWeight: '700' },
  body: { color: colors.ink, fontSize: 16 },
  muted: { color: colors.muted, fontSize: 14 },
  mutedInk: { color: colors.muted },
  name: { color: colors.ink, fontSize: 18, fontWeight: '600' },
  token: { color: colors.ink, fontSize: 28, fontWeight: '700', fontVariant: ['tabular-nums'] },
  toast: {
    flexDirection: 'row',
    gap: 8,
    backgroundColor: colors.mint,
    borderRadius: radius.input,
    padding: 12,
  },
  toastText: { flex: 1, color: colors.ink, fontSize: 16, fontWeight: '600' },
  glyph: { color: colors.ink, fontWeight: '700', fontSize: 16 },
  empty: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.line,
    borderRadius: radius.card,
    backgroundColor: colors.paper,
    padding: 20,
  },
  row: {
    flexDirection: 'column',
    gap: 12,
    backgroundColor: colors.paper,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 16,
  },
  rowText: { gap: 2 },
  rowSide: { alignSelf: 'flex-start', gap: 4, maxWidth: '100%' },
  refunded: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  refund: {
    minHeight: 48,
    borderRadius: radius.input,
    backgroundColor: colors.green,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  refundDisabled: { backgroundColor: colors.line },
  refundText: { color: colors.paper, fontSize: 16, fontWeight: '700' },
  more: { minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  moreText: { color: colors.green, fontSize: 16, fontWeight: '600' },
  loadError: {
    gap: 12,
    backgroundColor: colors.paper,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 16,
  },
  errorRow: { flexDirection: 'row', gap: 8 },
  errorGlyph: { color: colors.danger, fontWeight: '700', fontSize: 16 },
  errorText: { flex: 1, color: colors.danger, fontSize: 16, fontWeight: '600' },
  infoGlyph: { color: colors.ink, fontWeight: '700', fontSize: 16 },
  access: { flex: 1, padding: 24, gap: 16, backgroundColor: colors.cream },
  accessTitle: { flex: 1, color: colors.ink, fontSize: 22, fontWeight: '700' },
  primary: {
    minHeight: 56,
    borderRadius: radius.input,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  primaryText: { color: colors.paper, fontWeight: '700', fontSize: 16 },
});
