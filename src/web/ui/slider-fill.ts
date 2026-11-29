/** Sets how much of a range input's track is filled. */
export const sliderFill = (value: number, min: number, max: number) => ({
  "--fill": `${Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100))}%`,
});
