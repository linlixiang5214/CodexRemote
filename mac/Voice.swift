import Foundation
import AVFoundation
import Speech

// Runs as a short-lived child. Never record the microphone or use network speech recognition.
@main struct VoiceTranscriber {
    enum Issue:String,Error { case unsupported, model, duration, format, empty, failed }

    static func main() async {
        var result=[String:String]()
        do {
            guard CommandLine.arguments.count == 2 else {throw Issue.format}
            guard #available(macOS 26.0,*) else {throw Issue.unsupported}
            let path=URL(fileURLWithPath:CommandLine.arguments[1])
            guard let audio=try? AVAudioFile(forReading:path) else {throw Issue.format}
            let duration=Double(audio.length)/audio.processingFormat.sampleRate
            guard duration.isFinite,duration>0,duration<=120.1 else {throw Issue.duration}
            guard audio.processingFormat.channelCount<=2 else {throw Issue.format}
            guard try audible(audio) else {throw Issue.empty}
            // Re-open so compressed audio starts at the first frame as well.
            let text=try await recognize(AVAudioFile(forReading:path)).trimmingCharacters(in:.whitespacesAndNewlines)
            guard !text.isEmpty else {throw Issue.empty}
            result["text"]=text
        } catch let e as Issue {result["error"]=e.rawValue}
          catch {result["error"]="failed"}
        if let data=try? JSONSerialization.data(withJSONObject:result) {
            FileHandle.standardOutput.write(data)
        }
    }

    static func audible(_ file:AVAudioFile) throws -> Bool {
        let format=file.processingFormat
        guard format.sampleRate>=8000,format.sampleRate<=192000,
              let buffer=AVAudioPCMBuffer(pcmFormat:format,frameCapacity:AVAudioFrameCount(format.sampleRate/50)),
              let channels=buffer.floatChannelData else {throw Issue.format}
        var voiced=0
        // Count 20 ms frames over -55 dBFS. Do not send silence or a single click to ASR.
        for _ in 0..<6010 {
            try file.read(into:buffer,frameCount:buffer.frameCapacity)
            let count=Int(buffer.frameLength)
            if count==0 {break}
            var energy=0.0
            for channel in 0..<Int(format.channelCount){
                var sum=0.0
                for i in 0..<count {
                    let sample=Double(channels[channel][i])
                    sum+=sample*sample
                }
                energy=max(energy,sum/Double(count))
            }
            if energy>0.00000316 {voiced+=1}
            if voiced>=5 {return true}
        }
        return false
    }

    @available(macOS 26.0,*)
    static func prepare(_ module:any SpeechModule) async throws {
        do {
            if let request=try await AssetInventory.assetInstallationRequest(supporting:[module]) {
                try await request.downloadAndInstall()
            }
            guard await AssetInventory.status(forModules:[module]) == .installed else {throw Issue.model}
        } catch {throw Issue.model}
    }

    @available(macOS 26.0,*)
    static func recognize(_ file:AVAudioFile) async throws -> String {
        let wanted=Locale(identifier:"zh_CN")
        var parts=[String]()
        if SpeechTranscriber.isAvailable,let locale=await SpeechTranscriber.supportedLocale(equivalentTo:wanted) {
            let transcriber=SpeechTranscriber(locale:locale,preset:.transcription)
            try await prepare(transcriber)
            let engine=SpeechAnalyzer(modules:[transcriber])
            let results=Task {
                var lines=[String]()
                for try await r in transcriber.results {lines.append(String(r.text.characters))}
                return lines
            }
            defer {results.cancel()}
            try await engine.start(inputAudioFile:file,finishAfterFile:true)
            parts=try await results.value
        } else if let locale=await DictationTranscriber.supportedLocale(equivalentTo:wanted) {
            let transcriber=DictationTranscriber(locale:locale,preset:.longDictation)
            try await prepare(transcriber)
            let engine=SpeechAnalyzer(modules:[transcriber])
            let results=Task {
                var lines=[String]()
                for try await r in transcriber.results {lines.append(String(r.text.characters))}
                return lines
            }
            defer {results.cancel()}
            try await engine.start(inputAudioFile:file,finishAfterFile:true)
            parts=try await results.value
        } else {throw Issue.unsupported}
        return parts.joined()
    }
}
