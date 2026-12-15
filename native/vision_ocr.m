// macOS Vision OCR 命令行助手（Objective-C 版，避免 Swift 工具链依赖）
// 用法: vision_ocr <image_path>
// 输出: {"ms":123,"lines":[{"t":"文本","x":0.1,"y":0.2,"w":0.3,"h":0.02,"conf":0.98}]}
// 坐标: 归一化 0..1，原点左上。只依赖系统 Foundation/Vision/ImageIO。

#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <ImageIO/ImageIO.h>
#import <CoreGraphics/CoreGraphics.h>

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 2) {
            fprintf(stderr, "usage: vision_ocr <image_path>\n");
            return 2;
        }
        NSString *path = [NSString stringWithUTF8String:argv[1]];
        NSURL *url = [NSURL fileURLWithPath:path];
        CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
        if (!src) { fprintf(stderr, "cannot open image\n"); return 2; }
        CGImageRef cg = CGImageSourceCreateImageAtIndex(src, 0, NULL);
        CFRelease(src);
        if (!cg) { fprintf(stderr, "cannot decode image\n"); return 2; }

        NSDate *start = [NSDate date];
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:cg options:@{}];
        VNRecognizeTextRequest *req = [[VNRecognizeTextRequest alloc] init];
        req.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
        req.usesLanguageCorrection = YES;
        req.recognitionLanguages = @[@"zh-Hans", @"en-US"];

        NSError *err = nil;
        BOOL ok = [handler performRequests:@[req] error:&err];
        if (!ok || err) {
            fprintf(stderr, "vision failed: %s\n", (err.localizedDescription ?: @"unknown").UTF8String);
            return 2;
        }
        CGImageRelease(cg);

        NSMutableArray *lines = [NSMutableArray array];
        for (VNRecognizedTextObservation *obs in req.results) {
            VNRecognizedText *top = [[obs topCandidates:1] firstObject];
            if (!top) continue;
            CGRect bb = obs.boundingBox;
            [lines addObject:@{
                @"t": top.string ?: @"",
                @"x": @(bb.origin.x),
                @"y": @(1.0 - (bb.origin.y + bb.size.height)),
                @"w": @(bb.size.width),
                @"h": @(bb.size.height),
                @"conf": @(top.confidence),
            }];
        }
        NSInteger ms = (NSInteger)([[NSDate date] timeIntervalSinceDate:start] * 1000);
        NSDictionary *payload = @{@"ms": @(ms), @"lines": lines};
        NSData *data = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
        fwrite(data.bytes, 1, data.length, stdout);
    }
    return 0;
}