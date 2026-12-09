import type { DiscardEffect, PushBlock, PushFailure, PushTargetsAnswer } from '../src/protocol.ts'
import { isConflictCode } from '../src/protocol.ts'
import { t } from './i18n.ts'

export type PushMenuState =
  | { kind: 'checking' }
  | { kind: 'ready'; branch: string; target: string }
  | { kind: 'blocked'; reason: PushBlock }
  | { kind: 'pushing'; target: string | null }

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
