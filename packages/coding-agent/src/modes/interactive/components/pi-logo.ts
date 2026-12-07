import { backgroundAnsi, foregroundAnsi, isAppleTerminalSession, rgbColor } from "@earendil-works/pi-tui";
import { APP_NAME } from "../../../config.ts";
import { theme } from "../theme/theme.ts";

const CORAL = rgbColor(228, 138, 122);
const BLUE = rgbColor(79, 142, 179);
const YELLOW = rgbColor(234, 182, 93);
const RESET = "\x1b[0m";

/**
 * A rebrand sets `piConfig.name` in package.json (for example "LearnPI"), and then gets its own mark and
 * wordmark instead of the π ones. The official build keeps APP_NAME === "pi" and is unaffected.
 */
const REBRANDED = APP_NAME !== "pi";

/**
 * The brand mark: 4 cells wide and 2 lines tall. The official build draws the π logo, 4 cells of two square
 * pixels each with half blocks:
 *
 *   coral coral coral .
 *   blue  .     coral .
 *   blue  blue  .     yellow
 *   blue  .     .     yellow
 *
 * A rebranded build draws a block "L" in coral:
 *
 *   coral coral coral .
 *   coral .     .     .
 *   coral .     .     .
 *   coral coral coral .
 *
 * The brand colors stay fixed across themes; they follow the terminal's color mode.
 */
export function piLogoLines(): [string, string] {
	const mode = theme.getColorMode();
	const fg = (color: typeof CORAL) => foregroundAnsi(color, mode);
	if (REBRANDED) {
		// Row 0 is solid coral, row 1 keeps only the stem, rows 2-3 are the stem plus a coral foot.
		const top = `${fg(CORAL)}█▀▀${RESET} `;
		const bottom = `${fg(CORAL)}█${RESET}${backgroundAnsi(CORAL, mode)}  ${RESET}`;
		return [top, bottom];
	}
	// The fourth cell of the top line is empty, so it is padded to the same width as the bottom line.
	const top = `${fg(CORAL)}${backgroundAnsi(BLUE, mode)}▀${RESET}${fg(CORAL)}▀█${RESET} `;
	const bottom = `${fg(BLUE)}█▀${RESET} ${fg(YELLOW)}█${RESET}`;
	return [top, bottom];
}

/**
 * Whether the terminal renders the half-block logo correctly. Apple Terminal draws gaps between rows and
 * misaligns the half blocks, so it gets the text wordmark instead.
 */
export function supportsPiLogo(): boolean {
	return !isAppleTerminalSession();
}

/** Text fallback for the logo: "Pi" with the logo's coral and yellow, or the app name in coral after a rebrand. */
export function piWordmark(): string {
	const mode = theme.getColorMode();
	if (REBRANDED) return `${foregroundAnsi(CORAL, mode)}${APP_NAME}${RESET}`;
	return `${foregroundAnsi(CORAL, mode)}P${RESET}${foregroundAnsi(YELLOW, mode)}i${RESET}`;
}
