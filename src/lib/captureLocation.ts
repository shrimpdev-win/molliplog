import { invoke } from './native';
import { isDesktopApp } from './platform';

export interface CaptureLocation { directory: string; defaultDirectory: string; custom: boolean }
export interface SavedCapture { fileName: string; directory: string }
export const canChooseCaptureFolder = isDesktopApp && typeof navigator !== 'undefined' && /Win/i.test(navigator.platform);
export const getCaptureLocation = () => invoke<CaptureLocation>('capture_save_location');
export const chooseCaptureDirectory = () => invoke<CaptureLocation | null>('choose_capture_directory');
export const resetCaptureDirectory = () => invoke<CaptureLocation>('set_capture_directory', { directory: null });
export const openCaptureDirectory = () => invoke<void>('open_capture_directory');
