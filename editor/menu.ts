import type { DiscardEffect, PushBlock, PushFailure, PushTargetsAnswer } from '../src/protocol.ts'
import { isConflictCode } from '../src/protocol.ts'
import { t } from './i18n.ts'
import { shortSha } from './logic.ts'

export type PushMenuState =
  | { kind: 'checking' }
  | { kind: 'ready'; branch: string; target: string }
  | { kind: 'blocked'; reason: PushBlock }
  | { kind: 'pushing'; target: string | null }

export type MenuEntry =
  | { kind: 'item'; label: string; hint: string | null; disabled: boolean; run: (() => void) | null }
  | { kind: 'separator' }

export type CommitMenuActions = {
  push: (sha: string, branch: string, target: string) => void
  copy: (sha: string) => void
}

/** What the commit row's item shows: checking, a target, a block reason, or a push already running. */
export function pushMenuState(pushing: { sha: string; target: string | null } | null, targets: PushTargetsAnswer | null): PushMenuState {
  if (pushing) return { kind: 'pushing', target: pushing.target }
  if (targets === null) return { kind: 'checking' }
  if (!targets.ok) return { kind: 'blocked', reason: targets.reason }
  return { kind: 'ready', branch: targets.branch, target: targets.label }
}

export function pushBlockedText(reason: PushBlock): string {
  switch (reason) {
    case 'detached':
      return t('menu.push.blocked.detached')
    case 'not-on-branch':
      return t('menu.push.blocked.not-on-branch')
    case 'no-upstream':
      return t('menu.push.blocked.no-upstream')
    case 'local-upstream':
      return t('menu.push.blocked.local-upstream')
    case 'already-pushed':
      return t('menu.push.blocked.already-pushed')
    case 'needs-force':
      return t('menu.push.blocked.needs-force')
  }
}

function pushItem(
  sha: string,
  pushing: { sha: string; target: string | null } | null,
  targets: PushTargetsAnswer | null,
  errorHint: string | null,
  actions: CommitMenuActions
): MenuEntry {
  const pending = pushMenuState(pushing, targets)
  const label = t('menu.push')
  if (pending.kind === 'pushing') {
    return {
      kind: 'item',
      label,
      hint: t('menu.pushing', { sha: shortSha(pushing?.sha ?? sha), target: pending.target ?? '' }),
      disabled: true,
      run: null
    }
  }
  if (pending.kind === 'checking') return { kind: 'item', label, hint: errorHint ?? t('menu.checking'), disabled: true, run: null }
  if (pending.kind === 'blocked') return { kind: 'item', label, hint: pushBlockedText(pending.reason), disabled: true, run: null }
  return {
    kind: 'item',
    label,
    hint: t('menu.push.target', { target: pending.target }),
    disabled: false,
    run: () => actions.push(sha, pending.branch, pending.target)
  }
}

/** The commit row's menu: push (with its current state), a separator, then an always-enabled copy. */
export function commitMenuEntries(
  sha: string,
  pushing: { sha: string; target: string | null } | null,
  targets: PushTargetsAnswer | null,
  errorHint: string | null,
  actions: CommitMenuActions
): MenuEntry[] {
  return [
    pushItem(sha, pushing, targets, errorHint, actions),
    { kind: 'separator' },
    { kind: 'item', label: t('menu.copySha'), hint: null, disabled: false, run: () => actions.copy(sha) }
  ]
}

export function pushFailureText(reason: PushFailure, message: string | null): string {
  if (reason === 'branch-changed') return t('menu.push.blocked.branch-changed')
  if (reason === 'timeout') return t('menu.push.blocked.timeout')
  if (reason === 'failed') return t('menu.push.failed', { message: message ?? '' })
  return pushBlockedText(reason)
}

export type DiscardBlock = 'directory' | 'conflict'

/** Why the file's item is greyed out: a folder row, or a file mid-merge. */
export function discardBlockedReason(code: string, path: string): DiscardBlock | null {
  if (path.endsWith('/')) return 'directory'
  return isConflictCode(code) ? 'conflict' : null
}

export function discardBlockedText(reason: DiscardBlock): string {
  return reason === 'directory' ? t('discard.blocked.directory') : t('discard.blocked.conflict')
}

export type DiscardConfirm = { title: string; body: string; confirm: string; cancel: string }

/** The confirm dialog's text, naming the file and what the effect destroys. */
export function discardConfirm(effect: DiscardEffect, path: string, oldPath: string | null): DiscardConfirm {
  const body =
    effect === 'restore'
      ? t('discard.confirm.restore', { path })
      : effect === 'delete-new'
        ? t('discard.confirm.new', { path })
        : effect === 'delete-untracked'
          ? t('discard.confirm.untracked', { path })
          : t('discard.confirm.rename', { path, oldPath: oldPath ?? '' })
  return {
    title: t('discard.confirm.title'),
    body,
    confirm: t('discard.confirm.confirm'),
    cancel: t('discard.confirm.cancel')
  }
}
