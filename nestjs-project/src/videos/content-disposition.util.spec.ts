import { buildContentDisposition } from './content-disposition.util';

describe('buildContentDisposition', () => {
  it('should keep plain ASCII names as they are', () => {
    expect(buildContentDisposition('attachment', 'trip.mp4')).toBe(
      `attachment; filename="trip.mp4"; filename*=UTF-8''trip.mp4`,
    );
  });

  it('should add a UTF-8 form and an ASCII fallback for accented names', () => {
    expect(buildContentDisposition('inline', 'férias de verão.mp4')).toBe(
      `inline; filename="f_rias de ver_o.mp4"; filename*=UTF-8''f%C3%A9rias%20de%20ver%C3%A3o.mp4`,
    );
  });

  it('should neutralize quotes so the header cannot be broken', () => {
    expect(buildContentDisposition('attachment', 'a"b\\c.mp4')).toBe(
      `attachment; filename="a_b_c.mp4"; filename*=UTF-8''a%22b%5Cc.mp4`,
    );
  });
});
