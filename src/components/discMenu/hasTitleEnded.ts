/**
 * Checks whether a title played to its end, rather than being stopped.
 * @param positionTicks The position it stopped at.
 * @param runTimeTicks The title's playing time.
 * @returns _true_ if it ended.
 */
export function hasTitleEnded(positionTicks: number, runTimeTicks: number): boolean {
    // Players rarely stop at the exact end, and a disc's own playing times are approximate.
    const toleranceTicks = 3 * 10_000_000;
    return positionTicks >= runTimeTicks - Math.min(toleranceTicks, runTimeTicks / 10);
}
