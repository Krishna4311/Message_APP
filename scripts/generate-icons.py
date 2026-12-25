"""Generate the original paired-line app mark at manifest icon sizes."""
from pathlib import Path
import struct
import zlib


def chunk(name, data):
    return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data)&0xffffffff)


def icon(size):
    def color(x,y):
        u,v=x/size,y/size
        # Two offset rounded lines, with maskable padding around the mark.
        for left,right,top,bottom in ((.28,.65,.34,.47),(.35,.72,.55,.68)):
            radius=(bottom-top)/2
            cx=min(max(u,left+radius),right-radius)
            cy=(top+bottom)/2
            if (u-cx)**2+(v-cy)**2<=radius**2:return (242,242,242)
        return (14,14,14)
    pixels=b''.join(b'\0'+bytes(channel for x in range(size) for channel in color(x,y)) for y in range(size))
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',size,size,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(pixels))+chunk(b'IEND',b'')


def og_preview(width=1200, height=630):
    """Generate a private generic social preview card with the paired-line mark."""
    mark = 220
    left_edge = (width - mark) // 2
    top_edge = (height - mark) // 2
    # Precompute rounded card mask for the centered mark inside the canvas.
    bg = (250, 247, 242)   # Warm canvas (#FAF7F2)
    tile = (38, 34, 30)    # Warm espresso (#26221E)
    line = (242, 242, 242)
    corner = 52
    rows = []
    for y in range(height):
        row = bytearray([0])
        in_y = top_edge <= y < top_edge + mark
        for x in range(width):
            in_x = left_edge <= x < left_edge + mark
            pixel = bg
            if in_x and in_y:
                lx = x - left_edge
                ly = y - top_edge
                cx = min(max(lx, corner), mark - 1 - corner)
                cy = min(max(ly, corner), mark - 1 - corner)
                if (lx - cx) ** 2 + (ly - cy) ** 2 <= corner ** 2:
                    pixel = tile
                    u, v = lx / mark, ly / mark
                    for left, right, top, bottom in ((.28, .65, .34, .47), (.35, .72, .55, .68)):
                        radius = (bottom - top) / 2
                        px = min(max(u, left + radius), right - radius)
                        py = (top + bottom) / 2
                        if (u - px) ** 2 + (v - py) ** 2 <= radius ** 2:
                            pixel = line
                            break
            row.extend(pixel)
        rows.append(bytes(row))
    pixels = b''.join(rows)
    return (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
        + chunk(b'IDAT', zlib.compress(pixels, level=6))
        + chunk(b'IEND', b'')
    )


for dimension in (192, 512):
    Path(f'public/icon-{dimension}.png').write_bytes(icon(dimension))
Path('public/og-preview.png').write_bytes(og_preview())
