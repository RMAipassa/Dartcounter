import type { BoardCommandOutcome } from './autodarts-local'

export const boardCommandMessages: Record<BoardCommandOutcome, string> = {
  STARTED: 'Board detection started. Ready to throw.',
  ALREADY_RUNNING: 'Board detection is already running.',
  RESET: 'Detection reset. Score any remaining draft manually if needed.',
  READY: 'Calibration finished. Ready to throw.',
  READY_UNCONFIRMED: 'Board is ready to throw. Dartcounter could not confirm a new calibration.',
  DETECTION_STOPPED: 'Calibration finished. Use Start board before throwing.',
  FINISHED: 'Calibration finished. Check that the board is ready before throwing.',
}

const boardErrors: Readonly<Record<string, string>> = {
  BOARD_COMMAND_BUSY: 'The board is already processing a command. Wait until it is ready.',
  BOARD_COMMAND_UNCONFIRMED: 'Board Manager did not confirm the command. Check the board before trying again.',
  BOARD_COMMAND_UNSUPPORTED: 'This version of Board Manager does not support that command.',
  BOARD_COMMAND_REJECTED: 'Board Manager rejected the command. Check the board and try again.',
  BOARD_CALIBRATION_FAILED: 'Board Manager reported that calibration failed. Check the cameras and lighting in Board Manager, then try again.',
  BOARD_CALIBRATION_UNCONFIRMED: 'Dartcounter could not confirm calibration finished. Check Board Manager before throwing.',
  BOARD_RESET_UNCONFIRMED: 'Board Manager accepted the reset, but Dartcounter could not confirm the board is ready. Remove any darts and check Board Manager.',
  BOARD_START_UNCONFIRMED: 'Board Manager accepted the start command, but Dartcounter could not confirm detection is running. Check Board Manager before throwing.',
  BRIDGE_BOARD_DETECTION_STOPPED: 'Board Manager is reachable. Start detection in Autodarts and try again.',
}

export function boardErrorMessage(reason: string, fromBrowser = false): string {
  if (reason === 'BRIDGE_BOARD_UNREACHABLE') {
    return fromBrowser
      ? 'This browser could not reach Board Manager. Check the address and Wi-Fi, and allow local network access in Chrome or Edge.'
      : 'Dartcounter could not reach Board Manager. Check the address and that the board is on a network the server can reach.'
  }
  if (reason === 'BROWSER_BOARD_NOT_CONFIGURED') return 'Save a board address on this browser under Account → Boards.'
  return Object.hasOwn(boardErrors, reason)
    ? boardErrors[reason]
    : 'No Autodarts board state was returned. Check that the address opens Board Manager.'
}
