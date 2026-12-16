// 03 B3 — Android history list (UX §9a, §0 ledger labels; UX-AC-23, UX-AC-30, D-36).
// Contract (tester, M1): `LedgerList({ rows, hasMore, onShowMore })` renders the given rows in order (newest first,
// as read), each row one accessible element; "Show more" (≥ 48 dp) only when `hasMore`.
// Row a11y label: "<Android label>[, order <order_ref>], <d MMMM yyyy in Asia/Kolkata>, <n> credits added|removed".
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { LedgerList } from './LedgerList';

type Props = Parameters<typeof LedgerList>[0];
type Row = Props['rows'][number];

const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const MEMBERSHIP = 'aaaaaaaa-0000-4000-8000-0000000000a1';
// 04:45 UTC = 10:15 am IST, 3 Dec 2026 in both zones.
const AT = '2026-12-03T04:45:00+00:00';
const entry = (over: Partial<Row>): Row =>
  ({
    id: 'eeeeeeee-0000-4000-8000-000000000001',
    membership_id: MEMBERSHIP,
    center_id: CENTER_A,
    entry_type: 'grant',
    quantity: 5,
    order_ref: null,
    voids_entry_id: null,
    voided_by_entry_id: null,
    voided_at: null,
    created_at: AT,
    ...over,
  }) as Row;

const GRANT = entry({ id: 'eeeeeeee-0000-4000-8000-000000000003', entry_type: 'grant', quantity: 5, order_ref: 'E2E-FIX-B-0001' });
const GRANT_VOID = entry({
  id: 'eeeeeeee-0000-4000-8000-000000000004',
  entry_type: 'grant_void',
  quantity: -5,
  voids_entry_id: 'eeeeeeee-0000-4000-8000-000000000003',
});
const OPENING = entry({ id: 'eeeeeeee-0000-4000-8000-000000000002', entry_type: 'opening_balance', quantity: 10 });

describe('LedgerList', () => {
  it('row a11y label', async () => {
    await render(<LedgerList rows={[GRANT_VOID, GRANT, OPENING]} hasMore={false} onShowMore={jest.fn()} />);
    const expected = [
      'Plan removed (correction), 3 December 2026, 5 credits removed',
      'Plan added, order E2E-FIX-B-0001, 3 December 2026, 5 credits added',
      'Carried over from your old card, 3 December 2026, 10 credits added',
    ];
    const rows = screen.getAllByLabelText(/, 3 December 2026, \d+ credits (added|removed)$/);
    expect(rows.map((r) => r.props.accessibilityLabel as string)).toEqual(expected);
    for (const r of rows) expect(r.props.accessible).toBe(true);
    // Visible: label, the order ID line for a plan, the signed change (true minus).
    expect(screen.getByText('Plan added')).toBeOnTheScreen();
    expect(screen.getByText('Order E2E-FIX-B-0001')).toBeOnTheScreen();
    expect(screen.getByText('+5')).toBeOnTheScreen();
    expect(screen.getByText('−5')).toBeOnTheScreen();
    expect(screen.getByText('+10')).toBeOnTheScreen();
  });

  it('Show more', async () => {
    const onShowMore = jest.fn();
    const view = await render(<LedgerList rows={[GRANT, OPENING]} hasMore onShowMore={onShowMore} />);
    const more = screen.getByRole('button', { name: 'Show more' });
    const style = StyleSheet.flatten(more.props.style) ?? {};
    expect(Number(style.minHeight)).toBeGreaterThanOrEqual(48);
    await fireEvent.press(more);
    expect(onShowMore).toHaveBeenCalledTimes(1);

    await view.rerender(<LedgerList rows={[GRANT, OPENING]} hasMore={false} onShowMore={onShowMore} />);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('no reason/actor rendered', async () => {
    // Even if a row carried console-only fields, the member list never renders them (D-36, O-5).
    const leaky = {
      ...GRANT_VOID,
      reason: 'E2E Tmp wrong amount reason',
      actor_id: '00000000-0000-4000-8000-0000000000ad',
      actor_role: 'center_admin',
      actor_name: 'E2E Admin',
    } as unknown as Row;
    await render(<LedgerList rows={[leaky, GRANT]} hasMore={false} onShowMore={jest.fn()} />);
    const tree = JSON.stringify(screen.toJSON());
    expect(tree).not.toContain('E2E Tmp wrong amount reason');
    expect(tree).not.toContain('00000000-0000-4000-8000-0000000000ad');
    expect(tree).not.toMatch(/center_admin|Center admin|E2E Admin|Reason/);
  });

  // 04 step A1 (characterization, spec Test strategy §2; green on 03 code): today's rule for a debit row with no
  // visit_token_no (03 rows and any debit read before 04-B). B8 appends the token case; this one stays green.
  it('debit −1 row without visit_token_no → "Shake", "−1", label "Shake, <date>, 1 credit removed"', async () => {
    const DEBIT = entry({ id: 'eeeeeeee-0000-4000-8000-000000000005', entry_type: 'debit', quantity: -1 });
    await render(<LedgerList rows={[DEBIT]} hasMore={false} onShowMore={jest.fn()} />);
    const row = screen.getByLabelText('Shake, 3 December 2026, 1 credit removed');
    expect(row.props.accessible).toBe(true);
    expect(screen.getByText('Shake')).toBeOnTheScreen();
    expect(screen.getByText('−1')).toBeOnTheScreen();
    expect(screen.getByText('3 Dec 2026, 10:15 am')).toBeOnTheScreen();
    const tree = JSON.stringify(screen.toJSON());
    expect(tree).not.toMatch(/Token|Order /);
  });

  // 04 B8 (AC-30, UX §1 History, §12 `ledger.debit.secondary`; plan B8 copy fix [Certain]: the TalkBack change stays
  // the 03 wording "1 credit removed"). A debit with `visit_token_no` shows the secondary line "Token 012" (formatToken)
  // and reads the token digit by digit. The A1 case above (no token) stays green.
  it('debit with token → "Token 012", label "Shake, token 0 1 2, <date>, 1 credit removed"', async () => {
    const DEBIT = entry({ id: 'eeeeeeee-0000-4000-8000-000000000006', entry_type: 'debit', quantity: -1, visit_token_no: 12 });
    await render(<LedgerList rows={[DEBIT, GRANT]} hasMore={false} onShowMore={jest.fn()} />);
    const row = screen.getByLabelText('Shake, token 0 1 2, 3 December 2026, 1 credit removed');
    expect(row.props.accessible).toBe(true);
    expect(screen.getByText('Shake')).toBeOnTheScreen();
    expect(screen.getByText('Token 012')).toBeOnTheScreen();
    expect(screen.getByText('−1')).toBeOnTheScreen();
    // Only the debit gets a token line; the plan row keeps its order line.
    expect(screen.getAllByText(/^Token /)).toHaveLength(1);
    expect(screen.getByLabelText('Plan added, order E2E-FIX-B-0001, 3 December 2026, 5 credits added')).toBeOnTheScreen();
    expect(screen.queryByText(/credit used/)).toBeNull();
  });

  // 05 step A2 (characterization, spec Test strategy §2, tester A-1; green on 04 code): a refund row whose
  // visit_token_no is null renders "Refund", "+1" and no token line. Stays true after B6 (B6 adds the token line only
  // for a non-null visit_token_no, in its own case).
  it('refund row with visit_token_no null → "Refund", "+1", no token line, label "Refund, <date>, 1 credit added"', async () => {
    const REFUND = entry({
      id: 'eeeeeeee-0000-4000-8000-000000000007',
      entry_type: 'refund',
      quantity: 1,
      visit_token_no: null,
    });
    await render(<LedgerList rows={[REFUND]} hasMore={false} onShowMore={jest.fn()} />);
    const row = screen.getByLabelText('Refund, 3 December 2026, 1 credit added');
    expect(row.props.accessible).toBe(true);
    expect(screen.getByText('Refund')).toBeOnTheScreen();
    expect(screen.getByText('+1')).toBeOnTheScreen();
    expect(screen.getByText('3 Dec 2026, 10:15 am')).toBeOnTheScreen();
    const tree = JSON.stringify(screen.toJSON());
    expect(tree).not.toMatch(/Token|token|Order /);
  });

  // 05 B6 (UX-AC-20, UX §3 History, §8 `ledger.refund.secondary`; AC-18: ledger_history.visit_token_no is filled for
  // the member's own refund rows). A refund with a token shows the secondary line "Token 012" and reads the token digit
  // by digit; no reason, no actor (D-36). The A2 null-token refund case above stays unedited and green.
  it('refund row with a non-null visit_token_no → "Refund", "Token 012", "+1", label "Refund, token 0 1 2, 3 December 2026, 1 credit added"', async () => {
    const REFUND = entry({
      id: 'eeeeeeee-0000-4000-8000-000000000008',
      entry_type: 'refund',
      quantity: 1,
      visit_token_no: 12,
    });
    const DEBIT = entry({ id: 'eeeeeeee-0000-4000-8000-000000000009', entry_type: 'debit', quantity: -1, visit_token_no: 12 });
    await render(<LedgerList rows={[REFUND, DEBIT, GRANT]} hasMore={false} onShowMore={jest.fn()} />);
    const row = screen.getByLabelText('Refund, token 0 1 2, 3 December 2026, 1 credit added');
    expect(row.props.accessible).toBe(true);
    expect(screen.getByText('Refund')).toBeOnTheScreen();
    expect(screen.getByText('+1')).toBeOnTheScreen();
    // One token line on the refund row and one on its debit; the plan row keeps its order line, no token.
    expect(screen.getAllByText('Token 012')).toHaveLength(2);
    expect(screen.getByLabelText('Shake, token 0 1 2, 3 December 2026, 1 credit removed')).toBeOnTheScreen();
    expect(screen.getByLabelText('Plan added, order E2E-FIX-B-0001, 3 December 2026, 5 credits added')).toBeOnTheScreen();
    // 4-digit tokens after 999, digit by digit.
    await render(<LedgerList rows={[{ ...REFUND, visit_token_no: 1234 }]} hasMore={false} onShowMore={jest.fn()} />);
    expect(screen.getByLabelText('Refund, token 1 2 3 4, 3 December 2026, 1 credit added')).toBeOnTheScreen();
    expect(screen.getByText('Token 1234')).toBeOnTheScreen();
    // Cycle-safe serialisation (owner decision 6): React elements held in props are skipped.
    const safeTree = JSON.stringify(screen.toJSON(), (_key, v: unknown) => {
      const tag = v && typeof v === 'object' ? (v as { $$typeof?: unknown }).$$typeof : undefined;
      return tag !== undefined && tag !== Symbol.for('react.test.json') ? undefined : v;
    });
    expect(safeTree).not.toMatch(/Reason|reason|actor/);
  });

  // 07-B B8, ruled #8 part 1 (owner 15 Dec 14:56; spec-07b §9 #8, UX-AC-B16; plan P-B14): replaces the 07-A
  // characterization "adjustment row on 1.1.0 code → Other entry, signed, no token". The label comes from @wp/domain
  // ledgerCopy.ts ("Correction" on Android, B-2 (a)), so this case is true from B8 on. It asserts nothing about a token
  // line (neither presence nor absence): that half of UX-AC-B16 is B10a's appended case.
  it('LedgerList — UX-AC-B16 Correction label: both rows read Correction, signed change, unlinked row label, no reason/actor', async () => {
    const LINKED = entry({
      id: 'eeeeeeee-0000-4000-8000-000000000010',
      entry_type: 'adjustment' as unknown as Row['entry_type'],
      quantity: 1,
      visit_token_no: 12,
    });
    const UNLINKED = entry({
      id: 'eeeeeeee-0000-4000-8000-000000000011',
      entry_type: 'adjustment' as unknown as Row['entry_type'],
      quantity: -2,
      visit_token_no: null,
    });
    await render(<LedgerList rows={[LINKED, UNLINKED]} hasMore={false} onShowMore={jest.fn()} />);
    expect(screen.getAllByText('Correction')).toHaveLength(2);
    expect(screen.queryByText('Other entry')).toBeNull();
    expect(screen.getByText('+1')).toBeOnTheScreen();
    expect(screen.getByText('\u22122')).toBeOnTheScreen();
    expect(screen.queryByText('-2')).toBeNull();
    const rows = screen.getAllByLabelText(/, 3 December 2026, \d+ credits? (added|removed)$/);
    const labels = rows.map((r) => r.props.accessibilityLabel as string);
    expect(labels).toHaveLength(2);
    expect(labels).toContain('Correction, 3 December 2026, 2 credits removed');
    const linked = labels.filter((l) => l !== 'Correction, 3 December 2026, 2 credits removed');
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatch(/^Correction, /);
    for (const r of rows) expect(r.props.accessible).toBe(true);
    // Cycle-safe serialisation (owner decision 6): React elements held in props are skipped.
    const safeTree = JSON.stringify(screen.toJSON(), (_key, v: unknown) => {
      const tag = v && typeof v === 'object' ? (v as { $$typeof?: unknown }).$$typeof : undefined;
      return tag !== undefined && tag !== Symbol.for('react.test.json') ? undefined : v;
    });
    expect(safeTree).not.toMatch(/Reason|reason|actor|adjustment/);
  });

  // 07-B B10a, ruled #8 part 2 (owner 15 Dec 14:56; spec-07b §9 #8, UX §B7, UX-AC-B16 token-line half; plan P-B14):
  // appended; the B8 label case above stays unedited. Same two rows as B8's case: a linked `adjustment` +1 shows the
  // secondary line "Token 012" and reads the token digit by digit, as `debit`/`refund` do; the unlinked −2 has no token
  // line. No reason, no actor (D-36).
  it('LedgerList — UX-AC-B16 Correction token line when linked', async () => {
    const LINKED = entry({
      id: 'eeeeeeee-0000-4000-8000-000000000010',
      entry_type: 'adjustment' as unknown as Row['entry_type'],
      quantity: 1,
      visit_token_no: 12,
    });
    const UNLINKED = entry({
      id: 'eeeeeeee-0000-4000-8000-000000000011',
      entry_type: 'adjustment' as unknown as Row['entry_type'],
      quantity: -2,
      visit_token_no: null,
    });
    await render(<LedgerList rows={[LINKED, UNLINKED]} hasMore={false} onShowMore={jest.fn()} />);
    const linked = screen.getByLabelText('Correction, token 0 1 2, 3 December 2026, 1 credit added');
    const unlinked = screen.getByLabelText('Correction, 3 December 2026, 2 credits removed');
    expect(linked.props.accessible).toBe(true);
    expect(unlinked.props.accessible).toBe(true);
    // "Token 012" once, on the linked row only.
    expect(screen.getAllByText('Token 012')).toHaveLength(1);
    expect(screen.getAllByText(/^Token /)).toHaveLength(1);
    expect(within(linked).getByText('Token 012')).toBeOnTheScreen();
    expect(within(unlinked).queryByText(/^Token /)).toBeNull();
    expect(within(linked).getByText('Correction')).toBeOnTheScreen();
    expect(within(linked).getByText('+1')).toBeOnTheScreen();
    expect(within(unlinked).getByText('\u22122')).toBeOnTheScreen();
    // Cycle-safe serialisation (owner decision 6): React elements held in props are skipped.
    const safeTree = JSON.stringify(screen.toJSON(), (_key, v: unknown) => {
      const tag = v && typeof v === 'object' ? (v as { $$typeof?: unknown }).$$typeof : undefined;
      return tag !== undefined && tag !== Symbol.for('react.test.json') ? undefined : v;
    });
    expect(safeTree).not.toMatch(/Reason|reason|actor|adjustment/);
  });
});
