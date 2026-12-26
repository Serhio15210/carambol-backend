import { fakeJpeg, fakePng } from '../../../test/utils/images';
import { inspectImage } from './table-media';

describe('inspectImage', () => {
  it('reads the real type and size from the header', () => {
    expect(inspectImage(fakeJpeg(640, 480))).toEqual({ type: 'jpg', width: 640, height: 480 });
    expect(inspectImage(fakePng(300, 200))).toEqual({ type: 'png', width: 300, height: 200 });
  });

  it('a photo turned by EXIF (orientation 6) has its displayed size', () => {
    expect(inspectImage(fakeJpeg(640, 480, 6))).toEqual({ type: 'jpg', width: 480, height: 640 });
    expect(inspectImage(fakeJpeg(640, 480, 3))).toEqual({ type: 'jpg', width: 640, height: 480 });
  });

  it('not an image, an empty file or a cut header: null, not an exception', () => {
    expect(inspectImage(Buffer.from('%PDF-1.7 not a picture'))).toBeNull();
    expect(inspectImage(Buffer.alloc(0))).toBeNull();
    expect(inspectImage(fakeJpeg(640, 480).subarray(0, 6))).toBeNull();
  });
});
