import {elements as el} from '../core/dom.js';
import {state} from '../core/state.js';
import {allowed, begin, end} from '../core/operations.js';
import {FAVORITE, photoTags, typedTags} from '../core/tags.js';
import {jsonPost} from '../services/frame-client.js';
import {controls, editedImage} from './render.js';
import {refreshGallery} from './gallery.js';
import {refreshSlideshow} from './slideshow.js';

// Tag changes go straight to the frame, independently of local adjustments.
async function changeTags(filename, change, status) {
  if (!allowed(state, 'tag') || !state.connected) return false;
  const frame = state.frame;
  ++state.galleryRequestGeneration;
  begin(state, 'tag'); controls();
  status.textContent = '';
  try {
    const result = await jsonPost(frame.base, '/api/settings/tags', {filename, session_id: state.session, ...change});
    if (state.frame !== frame || !state.connected) return false;
    if (result.filename !== filename || !photoTags(result)) throw new Error('Could not confirm the tag change.');
    const image = state.images.find(item => item.filename === filename);
    if (image) image.tags = result.tags;
    return true;
  } catch (error) {
    if (state.frame !== frame || !state.connected) return false;
    const message = error.status === 409 ? 'Another device is updating this photo. Try again in a moment.' : error.message;
    // A lost reply can follow a successful write. Don't send a second change.
    try {
      await refreshGallery({refreshStatus:false});
      status.textContent = message;
    } catch {
      status.textContent = `${message} Refresh the gallery to check the saved tags.`;
    }
    return false;
  } finally {
    end(state, 'tag'); controls();
    if (state.frame === frame) void refreshSlideshow();
  }
}

async function toggleFavorite(filename, status) {
  const tags = photoTags(state.images.find(image => image.filename === filename));
  if (tags) await changeTags(filename, {[tags.includes(FAVORITE) ? 'remove' : 'add']: [FAVORITE]}, status);
}

// The editor's controls change the tags of the photo being edited.
export async function toggleEditedFavorite() {
  const image = editedImage();
  if (image && !el.favorite.disabled) await toggleFavorite(image.filename, el['tag-status']);
}

export async function addTags() {
  const image = editedImage();
  const tags = typedTags(el['tag-input'].value);
  if (!image || !tags.length || el['add-tag'].disabled) return;
  if (await changeTags(image.filename, {add: tags}, el['tag-status'])) el['tag-input'].value = '';
}

export async function removeTag(button) {
  const image = editedImage();
  if (image && !button.disabled) await changeTags(image.filename, {remove: [button.dataset.tag]}, el['tag-status']);
}

// A gallery star changes a photo's favorite tag without opening the photo.
export async function toggleGalleryFavorite(star) {
  if (!star.disabled) await toggleFavorite(star.parentElement.dataset.filename, el['gallery-status']);
}
