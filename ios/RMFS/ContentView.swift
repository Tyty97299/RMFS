import SwiftUI

/// Full-screen host for the RMFS web engine. Everything below the status bar is the simulator.
struct ContentView: View {
    var body: some View {
        ZStack {
            Color(red: 0.012, green: 0.02, blue: 0.035)
                .ignoresSafeArea()
            WebAppView()
                .ignoresSafeArea(.all)
        }
        .background(Color.black)
        .ignoresSafeArea()
    }
}

#Preview {
    ContentView()
}
