// The release build stamps this module so HMR can detect a version change even
// when the loader reuses the same package directory. Source runs use package.json.
export const buildInfo = { version: '', commit: '' }
