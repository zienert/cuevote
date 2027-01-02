// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useState, useLayoutEffect, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Shield, FileText, Scale, ChevronRight, Music, Mail, Phone, Globe, Flag, Package, ExternalLink } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { SpinnerScreen } from './Spinner';
import { dangerousHtml } from '../utils/sanitizeHtml';
import { legalProfile } from '../constants/legalProfile';
import { LEGAL_DATES, inWords } from '../constants/legalDates';

const VALID_TABS = ['terms', 'privacy', 'imprint', 'attributions'];

export function LegalPage() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { language } = Language.useLanguage();
    const initialTab = VALID_TABS.includes(searchParams.get('tab')) ? searchParams.get('tab') : 'terms';
    const [activeTab, setActiveTab] = useState(initialTab);
    const [scrolled, setScrolled] = useState(false);
    const [legalContent, setLegalContent] = useState(null);

    useEffect(() => {
        import('../constants/legalContent').then((m) => setLegalContent(m.LEGAL_CONTENT));
    }, []);

    // Fallback to English if language is not supported
    const currentLang = legalContent && legalContent[language] ? language : 'en';
    const content = legalContent ? legalContent[currentLang] : null;

    useLayoutEffect(() => {
        window.scrollTo(0, 0);
        const handleScroll = () => setScrolled(window.scrollY > 20);
        window.addEventListener('scroll', handleScroll);
        return () => window.removeEventListener('scroll', handleScroll);
    }, []);

    useLayoutEffect(() => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }, [activeTab]);

    // A link such as /legal?tab=privacy#delete-account lands on that section
    // (app stores link there for account deletion, the app itself to
    // /legal#content-rules).
    const [hashTarget] = useState(() => window.location.hash.slice(1));
    useEffect(() => {
        if (!content || !hashTarget) return;
        document.getElementById(hashTarget)?.scrollIntoView({ block: 'start' });
    }, [content, hashTarget]);

    if (!content) {
        return <SpinnerScreen />;
    }

    // Such a link lands below the note on which language is binding: the
    // section it lands on repeats it.
    const landingNote = (section) => section.id && section.id === hashTarget && currentLang !== 'en' && (
        <div lang={currentLang} className="p-4 rounded-lg bg-neutral-800 border border-neutral-700 text-sm text-neutral-400 mb-6 italic">
            {content.disclaimer}
        </div>
    );

    const tabs = [
        { id: 'terms', label: content.tabs.terms.label, icon: Scale, desc: content.tabs.terms.desc },
        { id: 'privacy', label: content.tabs.privacy.label, icon: Shield, desc: content.tabs.privacy.desc },
        { id: 'imprint', label: content.tabs.imprint.label, icon: FileText, desc: content.tabs.imprint.desc },
        { id: 'attributions', label: content.tabs.attributions.label, icon: Package, desc: content.tabs.attributions.desc },
    ];

    const lastUpdated = inWords(LEGAL_DATES[activeTab], currentLang);

    // In most languages only the frame is translated and the texts are English:
    // each part names its own language, for screen readers.
    const langOf = (part) => (content[part] === legalContent.en[part] ? 'en' : currentLang);

    return (
        <div lang={currentLang} className="min-h-screen bg-[#050505] text-white font-sans selection:bg-orange-500/30">
            {/* Ambient Background */}
            <div className="fixed inset-0 pointer-events-none overflow-hidden">
                <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-orange-500/10 rounded-full blur-[120px]" />
                <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-purple-500/10 rounded-full blur-[120px]" />
            </div>

            {/* Navigation Bar */}
            <nav className={`fixed top-0 inset-x-0 z-[100] transition-all duration-300 ${scrolled ? 'bg-[#050505]/90 border-b border-white/5 pb-4 pt-[calc(1rem+env(safe-area-inset-top))]' : 'bg-[#050505]/60 pb-6 pt-[calc(1.5rem+env(safe-area-inset-top))]'} backdrop-blur-xl`}>
                <div className="max-w-7xl mx-auto px-6 flex items-center justify-between">
                    <button
                        onClick={() => navigate(-1)}
                        className="group flex items-center gap-2 text-neutral-400 hover:text-white transition-colors relative z-50 current-color"
                    >
                        <div className="p-2 rounded-full bg-white/5 group-hover:bg-white/10 transition-colors">
                            <ArrowLeft size={20} />
                        </div>
                        <span className="font-medium">{content.back}</span>
                    </button>
                    <div className="flex items-center gap-2">
                        <span className="font-bold tracking-tight text-white hidden md:block">{content.center}</span>
                    </div>
                </div>
            </nav>

            <main className="relative pt-[calc(8rem+env(safe-area-inset-top))] pb-[calc(5rem+env(safe-area-inset-bottom))] px-6 max-w-7xl mx-auto">
                {/* Hero Section */}
                <div className="text-center mb-16 animate-in fade-in slide-in-from-bottom-4 duration-700">
                    {/* Below 360 px the longest title word ("Transparencia", 300 px at
                        text-5xl) does not fit and would widen the page; break-words
                        keeps it inside on anything narrower still. */}
                    <h1 className="text-5xl max-[359px]:text-4xl md:text-7xl break-words font-bold mb-6 tracking-tight bg-gradient-to-br from-white via-white to-neutral-500 bg-clip-text text-transparent">
                        {content.title}
                    </h1>
                    <p className="text-xl text-neutral-400 max-w-2xl mx-auto leading-relaxed">
                        {content.subtitle}
                    </p>
                </div>

                <div className="flex flex-col lg:flex-row gap-12">
                    {/* Sidebar */}
                    <div lang={langOf('tabs')} className="lg:w-1/4 lg:sticky lg:top-36 h-fit space-y-4">
                        {tabs.map(tab => (
                            <button
                                key={tab.id}
                                onClick={() => setActiveTab(tab.id)}
                                className={`group w-full text-left p-4 rounded-2xl border transition-all duration-300 relative overflow-hidden ${activeTab === tab.id
                                    ? 'bg-neutral-900 border-orange-500/50 shadow-lg shadow-orange-500/10'
                                    : 'bg-neutral-900/50 border-white/5 hover:bg-neutral-900 hover:border-white/10'
                                    }`}
                            >
                                <div className={`absolute inset-0 bg-gradient-to-r from-orange-500/10 to-transparent opacity-0 transition-opacity duration-300 ${activeTab === tab.id ? 'opacity-100' : 'group-hover:opacity-100'}`} />
                                <div className="relative flex items-center justify-between">
                                    <div className="flex min-w-0 items-center gap-4">
                                        <div className={`flex-none p-2.5 rounded-xl transition-colors ${activeTab === tab.id
                                            ? 'bg-orange-500 text-white'
                                            : 'bg-white/5 text-neutral-400 group-hover:text-white'
                                            }`}>
                                            <tab.icon size={20} />
                                        </div>
                                        <div className="min-w-0 [overflow-wrap:anywhere]">
                                            <div className={`font-bold text-sm transition-colors ${activeTab === tab.id ? 'text-white' : 'text-neutral-300 group-hover:text-white'}`}>
                                                {tab.label}
                                            </div>
                                            <div className="text-[11px] text-neutral-500 font-medium uppercase tracking-wider mt-0.5">{tab.desc}</div>
                                        </div>
                                    </div>
                                    {activeTab === tab.id && <ChevronRight size={16} className="flex-none text-orange-500" />}
                                </div>
                            </button>
                        ))}
                    </div>

                    {/* Content Area */}
                    <div className="lg:w-3/4 min-h-[600px] animate-in fade-in slide-in-from-bottom-8 duration-500 fill-mode-both" key={activeTab + currentLang}>
                        <div className="p-8 md:p-12 rounded-3xl bg-neutral-900/50 border border-white/5 backdrop-blur-xl relative overflow-hidden">

                            {/* Header */}
                            <div className="flex flex-col md:flex-row md:items-baseline justify-between gap-2 border-b border-white/5 pb-6 mb-8">
                                <h2 lang={langOf('tabs')} className="break-words text-2xl font-bold text-white">
                                    {tabs.find(t => t.id === activeTab)?.label}
                                </h2>
                                <span className="text-xs text-neutral-500 font-mono">{content.lastUpdated}: {lastUpdated}</span>
                            </div>

                            <article lang={langOf(activeTab)} className="prose prose-invert prose-neutral max-w-none break-words prose-headings:font-bold prose-headings:text-white prose-p:text-neutral-400 prose-p:leading-relaxed prose-li:text-neutral-400 prose-strong:text-white prose-a:text-orange-500 hover:prose-a:text-orange-400">

                                {/* Which language is binding, on every tab: a link straight to
                                    the privacy tab (the stores' account-deletion link) shows it
                                    too. */}
                                <div lang={currentLang} className="p-4 rounded-lg bg-neutral-800 border border-neutral-700 text-sm text-neutral-400 mb-8 italic">
                                    {content.disclaimer}
                                </div>

                                {activeTab === 'terms' && (
                                    <>
                                        <p className="lead text-lg text-neutral-300">
                                            {content.terms.intro}
                                        </p>

                                        {content.terms.sections.map((section, idx) => (
                                            <div key={idx} id={section.id} className="mb-6 scroll-mt-32">
                                                {landingNote(section)}
                                                <h3>{section.title}</h3>
                                                {section.content && <p dangerouslySetInnerHTML={dangerousHtml(section.content)} />}
                                                {section.list && (
                                                    <ul>
                                                        {section.list.map((item, i) => (
                                                            <li key={i}>{item}</li>
                                                        ))}
                                                    </ul>
                                                )}
                                            </div>
                                        ))}
                                    </>
                                )}

                                {activeTab === 'privacy' && (
                                    <>
                                        <div className="p-4 rounded-lg bg-orange-500/10 border border-orange-500/20 text-sm text-neutral-300 mb-8">
                                            <strong className="text-orange-500 block mb-1">{content.privacy.summary.title}</strong>
                                            {content.privacy.summary.text}
                                        </div>

                                        {content.privacy.sections.map((section, idx) => (
                                            <div key={idx} id={section.id} className="mb-6 scroll-mt-32">
                                                {landingNote(section)}
                                                <h3>{section.title}</h3>
                                                {section.content && <p dangerouslySetInnerHTML={dangerousHtml(section.content)} />}
                                                {section.intro && <p>{section.intro}</p>}
                                                {section.list && (
                                                    <ul className="list-none pl-0 space-y-4">
                                                        {section.list.map((item, i) => (
                                                            <li key={i} className="pl-4 border-l-2 border-white/10">
                                                                <strong className="block text-white">{item.title}</strong>
                                                                <span className="text-sm" dangerouslySetInnerHTML={dangerousHtml(item.text)} />
                                                            </li>
                                                        ))}
                                                    </ul>
                                                )}
                                                {section.listSimple && (
                                                    <ul>
                                                        {section.listSimple.map((item, i) => (
                                                            <li key={i} dangerouslySetInnerHTML={dangerousHtml(item)} />
                                                        ))}
                                                    </ul>
                                                )}
                                            </div>
                                        ))}
                                    </>
                                )}

                                {activeTab === 'imprint' && (
                                    <div className="not-prose space-y-8">
                                        <div className="grid md:grid-cols-2 gap-8">
                                            <div className="space-y-4">
                                                <h3 className="text-white font-bold text-lg border-b border-white/10 pb-2">{content.imprint.operatorHeading}</h3>
                                                <div className="text-sm text-neutral-400 space-y-1">
                                                    <p className="font-medium text-white">{legalProfile.entityName}</p>
                                                    {/* Post only: nobody works there. */}
                                                    {legalProfile.isCommercial && <p className="pt-2">{content.imprint.postalAddress}</p>}
                                                    <p>{legalProfile.addressLines[0]}</p>
                                                    {legalProfile.addressLines[1] && <p>{legalProfile.addressLines[1]}</p>}
                                                    <p>{currentLang === 'nl' ? 'Nederland' : 'The Netherlands'}</p>
                                                </div>

                                            </div>

                                            <div className="space-y-4">
                                                <h3 className="text-white font-bold text-lg border-b border-white/10 pb-2">{currentLang === 'nl' ? 'Contact' : 'Contact'}</h3>
                                                <ul className="space-y-3 text-sm">
                                                    <li className="flex items-center gap-3 text-neutral-400">
                                                        <Mail size={16} />
                                                        <a href={`mailto:${legalProfile.contactEmail}`} className="text-orange-500 hover:text-white transition-colors">
                                                            {legalProfile.contactEmail}
                                                        </a>
                                                    </li>
                                                    <li className="flex items-center gap-3 text-neutral-400">
                                                        <Flag size={16} className="shrink-0" />
                                                        <a href={`mailto:${legalProfile.abuseEmail}?subject=Abuse%20Report`} className="text-neutral-300 hover:text-white transition-colors">
                                                            {content.imprint.abuse}
                                                        </a>
                                                    </li>
                                                    {legalProfile.phone && (
                                                        <li className="flex items-center gap-3 text-neutral-400">
                                                            <Phone size={16} />
                                                            <span>{legalProfile.phone}</span>
                                                        </li>
                                                    )}
                                                    <li className="flex items-center gap-3 text-neutral-400">
                                                        <Globe size={16} />
                                                        <a href="https://cuevote.com" className="text-neutral-300 hover:text-white transition-colors">www.cuevote.com</a>
                                                    </li>
                                                </ul>
                                            </div>
                                        </div>

                                        {(legalProfile.kvk || legalProfile.vat) && (
                                            <div className="p-6 rounded-xl bg-neutral-900 border border-white/5 space-y-4 text-sm">
                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                    {legalProfile.kvk && (
                                                        <div>
                                                            <span className="block text-neutral-500 text-xs uppercase tracking-wider mb-1">{currentLang === 'nl' ? 'KvK-nummer' : 'KVK (Chamber of Commerce)'}</span>
                                                            <span className="font-mono text-neutral-300">{legalProfile.kvk}</span>
                                                        </div>
                                                    )}
                                                    {legalProfile.vat && (
                                                        <div>
                                                            <span className="block text-neutral-500 text-xs uppercase tracking-wider mb-1">{currentLang === 'nl' ? 'Btw-id' : 'BTW (VAT ID)'}</span>
                                                            <span className="font-mono text-neutral-300">{legalProfile.vat}</span>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        )}

                                        <div className="grid md:grid-cols-2 gap-8">
                                            {[content.imprint.contactPoint, content.imprint.removalOrders].map(({ title, content: text }) => (
                                                <div key={title} className="space-y-4">
                                                    <h3 className="text-white font-bold text-lg border-b border-white/10 pb-2">{title}</h3>
                                                    <p className="text-sm text-neutral-400 leading-relaxed [&_a]:text-orange-500 hover:[&_a]:text-white" dangerouslySetInnerHTML={dangerousHtml(text)} />
                                                </div>
                                            ))}
                                        </div>

                                        <div className="text-xs text-neutral-500 leading-relaxed border-t border-white/5 pt-6 space-y-4">
                                            <p>
                                                <strong>{content.imprint.liability.title}</strong> {content.imprint.liability.text}
                                            </p>
                                        </div>
                                    </div>
                                )}

                                {activeTab === 'attributions' && (
                                    <>
                                        <p className="lead text-lg text-neutral-300">
                                            {content.attributions.intro}
                                        </p>

                                        <p className="not-prose mb-8">
                                            <a
                                                href={content.attributions.noticesUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-orange-500/10 border border-orange-500/30 text-orange-400 hover:bg-orange-500/20 hover:text-orange-300 transition-colors text-sm font-medium"
                                            >
                                                {content.attributions.noticesLinkLabel}
                                                <ExternalLink size={14} />
                                            </a>
                                        </p>

                                        <h3>{content.attributions.highlights.title}</h3>

                                        <div className="not-prose grid md:grid-cols-2 gap-6 mb-8">
                                            <div className="p-5 rounded-2xl bg-neutral-900/60 border border-white/5">
                                                <h4 className="text-white font-bold text-sm uppercase tracking-wider mb-3">{content.attributions.highlights.frontend.title}</h4>
                                                <ul className="space-y-1.5 text-sm text-neutral-400 list-disc list-inside marker:text-neutral-600">
                                                    {content.attributions.highlights.frontend.items.map((item, i) => (
                                                        <li key={i} dangerouslySetInnerHTML={dangerousHtml(item)} />
                                                    ))}
                                                </ul>
                                            </div>
                                            <div className="p-5 rounded-2xl bg-neutral-900/60 border border-white/5">
                                                <h4 className="text-white font-bold text-sm uppercase tracking-wider mb-3">{content.attributions.highlights.backend.title}</h4>
                                                <ul className="space-y-1.5 text-sm text-neutral-400 list-disc list-inside marker:text-neutral-600">
                                                    {content.attributions.highlights.backend.items.map((item, i) => (
                                                        <li key={i} dangerouslySetInnerHTML={dangerousHtml(item)} />
                                                    ))}
                                                </ul>
                                            </div>
                                            <div className="md:col-span-2 p-5 rounded-2xl bg-neutral-900/60 border border-white/5">
                                                <h4 className="text-white font-bold text-sm uppercase tracking-wider mb-3">{content.attributions.highlights.services.title}</h4>
                                                <ul className="space-y-1.5 text-sm text-neutral-400 list-disc list-inside marker:text-neutral-600">
                                                    {content.attributions.highlights.services.items.map((item, i) => (
                                                        <li key={i} dangerouslySetInnerHTML={dangerousHtml(item)} />
                                                    ))}
                                                </ul>
                                            </div>
                                        </div>

                                        <p dangerouslySetInnerHTML={dangerousHtml(content.attributions.ownLicense)} />
                                    </>
                                )}
                            </article>
                        </div>
                    </div>
                </div>
            </main>
        </div>
    );
}

