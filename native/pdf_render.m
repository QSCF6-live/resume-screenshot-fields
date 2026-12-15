#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <stdio.h>
#import <stdlib.h>

// pdf_render <in.pdf> <outdir> [dpi] [maxPages]
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 3) {
            fprintf(stderr, "usage: pdf_render <in.pdf> <outdir> [dpi] [maxPages]\n");
            return 2;
        }
        NSString *inPath = [NSString stringWithUTF8String:argv[1]];
        NSString *outDir = [NSString stringWithUTF8String:argv[2]];
        double dpi = argc > 3 ? atof(argv[3]) : 144.0;
        int maxPages = argc > 4 ? atoi(argv[4]) : 0;

        NSURL *url = [NSURL fileURLWithPath:inPath];
        CGPDFDocumentRef doc = CGPDFDocumentCreateWithURL((__bridge CFURLRef)url);
        if (!doc) {
            fprintf(stderr, "cannot open pdf: %s\n", argv[1]);
            return 3;
        }
        [[NSFileManager defaultManager] createDirectoryAtPath:outDir
                                  withIntermediateDirectories:YES
                                                   attributes:nil
                                                        error:nil];

        size_t n = CGPDFDocumentGetNumberOfPages(doc);
        if (maxPages > 0 && n > (size_t)maxPages) n = (size_t)maxPages;
        double scale = dpi / 72.0;

        for (size_t i = 1; i <= n; i++) {
            CGPDFPageRef page = CGPDFDocumentGetPage(doc, i);
            if (!page) continue;
            CGRect box = CGPDFPageGetBoxRect(page, kCGPDFMediaBox);
            if (box.size.width <= 0 || box.size.height <= 0) continue;
            int rot = CGPDFPageGetRotationAngle(page);
            double pw = (rot % 180 == 0) ? box.size.width : box.size.height;
            double ph = (rot % 180 == 0) ? box.size.height : box.size.width;
            size_t w = (size_t)(pw * scale);
            size_t h = (size_t)(ph * scale);
            if (w == 0 || h == 0) continue;

            CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
            CGContextRef ctx = CGBitmapContextCreate(NULL, w, h, 8, 0, cs,
                kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
            CGColorSpaceRelease(cs);
            if (!ctx) continue;

            CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
            CGContextFillRect(ctx, CGRectMake(0, 0, w, h));
            double s = fmin((double)w / box.size.width, (double)h / box.size.height);
            CGContextTranslateCTM(ctx, w / 2.0, h / 2.0);
            CGContextRotateCTM(ctx, rot * M_PI / 180.0);
            CGContextScaleCTM(ctx, s, s);
            CGContextTranslateCTM(ctx, -box.origin.x - box.size.width / 2.0,
                                       -box.origin.y - box.size.height / 2.0);
            CGContextDrawPDFPage(ctx, page);

            CGImageRef img = CGBitmapContextCreateImage(ctx);
            NSString *name = [NSString stringWithFormat:@"page-%03zu.png", i];
            NSURL *out = [NSURL fileURLWithPath:[outDir stringByAppendingPathComponent:name]];
            CGImageDestinationRef dest = CGImageDestinationCreateWithURL(
                (__bridge CFURLRef)out, CFSTR("public.png"), 1, NULL);
            if (dest) {
                CGImageDestinationAddImage(dest, img, NULL);
                CGImageDestinationFinalize(dest);
                CFRelease(dest);
            }
            CGImageRelease(img);
            CGContextRelease(ctx);
        }
        CGPDFDocumentRelease(doc);
    }
    return 0;
}