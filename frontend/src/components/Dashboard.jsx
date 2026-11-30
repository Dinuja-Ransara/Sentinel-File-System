import React, { useState } from 'react';
import { Upload, FileText, Share2, ShieldCheck, LogOut } from 'lucide-react';

export default function Dashboard() {
    const [files, setFiles] = useState([
        { id: 1, name: 'Project_Architecture.pdf', type: 'PDF', size: '2.4 MB', date: '2026-11-30' },
        { id: 2, name: 'Security_Audit_Report.docx', type: 'DOCX', size: '1.1 MB', date: '2026-11-28' },
    ]);

    const handleFileUpload = (e) => {
        const uploadedFile = e.target.files[0];
        if (uploadedFile) {
            const newFile = {
                id: files.length + 1,
                name: uploadedFile.name,
                type: uploadedFile.name.split('.').pop().toUpperCase(),
                size: `${(uploadedFile.size / (1024 * 1024)).toFixed(1)} MB`,
                date: new Date().toISOString().split('T')[0],
            };
            setFiles([newFile, ...files]);
        }
    };

    return (
        <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
            {/* Top Navbar */}
            <header className="border-b border-slate-800 bg-slate-900 px-6 py-4 flex justify-between items-center">
                <div className="flex items-center space-x-3">
                    <ShieldCheck className="w-8 h-8 text-emerald-400" />
                    <span className="text-xl font-bold tracking-wide">SecureVault</span>
                </div>
                <div className="flex items-center space-x-4">
                    <span className="text-sm text-slate-400">admin@vault.internal</span>
                    <button className="p-2 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-red-400 transition-colors">
                        <LogOut className="w-5 h-5" />
                    </button>
                </div>
            </header>

            {/* Main Content Area */}
            <main className="flex-1 max-w-5xl w-full mx-auto p-6 space-y-8">
                {/* Upload Box */}
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center relative overflow-hidden shadow-lg">
                    <input
                        type="file"
                        onChange={handleFileUpload}
                        className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                    />
                    <div className="flex flex-col items-center space-y-3 pointer-events-none">
                        <div className="p-4 bg-emerald-500/10 text-emerald-400 rounded-full">
                            <Upload className="w-8 h-8" />
                        </div>
                        <h2 className="text-lg font-semibold">Upload Document Securely</h2>
                        <p className="text-sm text-slate-400">Drag & drop files here, or click to browse (PDF, PNG, JPEG, DOCX)</p>
                    </div>
                </div>

                {/* Document List */}
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg">
                    <h3 className="text-lg font-semibold mb-4">Your Vaulted Documents</h3>
                    <div className="divide-y divide-slate-800">
                        {files.map((file) => (
                            <div key={file.id} className="py-4 flex items-center justify-between hover:bg-slate-850 px-3 rounded-lg transition-colors">
                                <div className="flex items-center space-x-3">
                                    <FileText className="w-6 h-6 text-emerald-400" />
                                    <div>
                                        <p className="font-medium text-sm">{file.name}</p>
                                        <p className="text-xs text-slate-500">{file.size} • Uploaded on {file.date}</p>
                                    </div>
                                </div>
                                <button className="flex items-center space-x-1 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs rounded-lg transition-colors">
                                    <Share2 className="w-4 h-4" />
                                    <span>Share Link</span>
                                </button>
                            </div>
                        ))}
                    </div>
                </div>
            </main>
        </div>
    );
}