// Photo tags as the frame reports them. `favorite` is built in and is the
// slideshow's default tag. A frame from before tags reports none, so its photos
// offer no tag controls.
export const FAVORITE = 'favorite';

// A gallery photo's tags, or null on a frame from before tags.
export const photoTags = image => (Array.isArray(image?.tags) && image.tags.every(tag => typeof tag === 'string') ? image.tags : null);

// The tags in use on the frame, and any others given, sorted without duplicates.
export function knownTags(images, others = []) {
  return [...new Set([...images.flatMap(image => photoTags(image) || []), ...others])].sort();
}

// Tags typed into a field. Tags can't contain commas, so commas separate them.
// The frame trims and lowercases them.
export function typedTags(text) {
  return text.split(',').map(tag => tag.trim()).filter(Boolean);
}
