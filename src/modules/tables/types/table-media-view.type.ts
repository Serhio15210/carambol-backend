// A media item as clients see it. The S3 key stays inside: clients get a signed URL that expires.
export type TableMediaView = {
  id: string;
  contentType: string;
  width: number | null;
  height: number | null;
  url: string;
  createdAt: Date;
};
