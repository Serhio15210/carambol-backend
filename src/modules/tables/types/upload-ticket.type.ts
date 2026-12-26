// The answer to "I want to upload a file": the browser PUTs the file to uploadUrl (with the same
// Content-Type), then confirms with mediaId.
export type UploadTicket = {
  mediaId: string;
  uploadUrl: string;
  expiresAt: Date;
};
